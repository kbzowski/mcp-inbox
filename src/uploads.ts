import { randomBytes } from 'node:crypto';
import { ToolInputError } from './errors/types';
import type { MessageAttachment } from './imap/mime-builder';

/** 25 MB: the largest attachment most SMTP providers accept at all. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;
const PENDING_TTL_MS = 15 * 60_000;
const READY_TTL_MS = 60 * 60_000;

interface Entry {
  filename: string;
  contentType: string | undefined;
  state: 'pending' | 'receiving' | 'ready';
  data: Buffer | null;
  expiresAt: number;
}

export interface CreatedUpload {
  id: string;
  url: string;
  expiresAt: number;
}

/**
 * Attachments uploaded over HTTP so their bytes never pass through the model
 * context. The id is the credential: it is unguessable, the URL accepts one
 * PUT, and the file is dropped once a message uses it or the TTL runs out.
 * Memory-only, so a restart forgets every upload.
 */
export class UploadStore {
  readonly #entries = new Map<string, Entry>();

  constructor(
    private readonly baseUrl: string,
    private readonly now: () => number = Date.now,
  ) {
    // Abandoned uploads would otherwise sit in memory until the next upload call.
    setInterval(() => this.#sweep(), 60_000).unref();
  }

  create(filename: string, contentType: string | undefined): CreatedUpload {
    this.#sweep();
    const id = randomBytes(24).toString('base64url');
    const expiresAt = this.now() + PENDING_TTL_MS;
    this.#entries.set(id, { filename, contentType, state: 'pending', data: null, expiresAt });
    return { id, url: `${this.baseUrl}/uploads/${id}`, expiresAt };
  }

  /** Reserve a pending slot for one PUT. False for unknown, expired or already used ids. */
  claim(id: string): boolean {
    this.#sweep();
    const entry = this.#entries.get(id);
    if (entry?.state !== 'pending') return false;
    entry.state = 'receiving';
    return true;
  }

  /** Store the bytes of a claimed slot. False if it expired meanwhile or memory is full. */
  commit(id: string, data: Buffer): boolean {
    const entry = this.#entries.get(id);
    if (entry?.state !== 'receiving') return false;
    if (this.#totalBytes() + data.length > MAX_TOTAL_BYTES) {
      this.#entries.delete(id);
      return false;
    }
    entry.state = 'ready';
    entry.data = data;
    entry.expiresAt = this.now() + READY_TTL_MS;
    return true;
  }

  attachment(id: string): MessageAttachment {
    this.#sweep();
    const entry = this.#entries.get(id);
    if (!entry) {
      throw new ToolInputError(
        'Unknown or expired upload_id. Call imap_create_upload again and re-upload the file.',
      );
    }
    if (entry.state !== 'ready' || entry.data === null) {
      throw new ToolInputError(
        'That upload_id has no file yet. PUT the file to the URL from imap_create_upload first.',
      );
    }
    return {
      filename: entry.filename,
      content: entry.data,
      ...(entry.contentType !== undefined && { contentType: entry.contentType }),
    };
  }

  delete(ids: Iterable<string>): void {
    for (const id of ids) this.#entries.delete(id);
  }

  #sweep(): void {
    const now = this.now();
    for (const [id, entry] of this.#entries) {
      if (entry.expiresAt <= now) this.#entries.delete(id);
    }
  }

  #totalBytes(): number {
    let total = 0;
    for (const entry of this.#entries.values()) total += entry.data?.length ?? 0;
    return total;
  }
}
