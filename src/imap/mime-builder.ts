import addressparser from 'nodemailer/lib/addressparser/index.js';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import type Mail from 'nodemailer/lib/mailer/index.js';
import { ToolInputError } from '../errors/types';

/**
 * Input shape for building a raw RFC 2822 message.
 *
 * This is a narrowed view of nodemailer's `Mail.Options` - we expose only
 * the fields the draft/reply/forward tools actually use. Nodemailer handles
 * RFC 2047 encoded-word for non-ASCII headers, RFC 5322 line folding,
 * multipart boundaries, and Message-ID generation automatically.
 */
export interface MessageAttachment {
  filename: string;
  content: Buffer;
  /** Omit to let nodemailer sniff the type from `filename`. */
  contentType?: string;
  /**
   * nodemailer defaults `message/*` parts to `inline`, which makes clients
   * expand a forwarded message instead of offering it as a saveable file.
   */
  contentDisposition?: 'attachment' | 'inline';
}

export interface BuildMessageInput {
  from: string;
  to: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  subject: string;
  text?: string;
  html?: string;
  /** Threading headers - required for reply/forward. */
  inReplyTo?: string;
  references?: string | string[];
  /** Optional extra headers (e.g. X-Mailer). */
  headers?: Record<string, string>;
  attachments?: MessageAttachment[];
}

/**
 * Build a raw RFC 2822 message buffer (Bcc header included, see `stripBcc`), suitable for `IMAP APPEND` to the
 * Drafts folder, a Sent-folder backup after SMTP send, or any other
 * on-the-wire scenario that needs a parseable message.
 *
 * Never hand-roll this - non-ASCII subjects, international recipients,
 * and long bodies all have rules that are easy to get wrong. Reuse
 * nodemailer's battle-tested builder.
 */
export async function buildRawMessage(input: BuildMessageInput): Promise<Buffer> {
  assertAddresses(input);

  const options: Mail.Options = {
    from: input.from,
    to: input.to,
    subject: input.subject,
    ...(input.cc !== undefined && { cc: input.cc }),
    ...(input.bcc !== undefined && { bcc: input.bcc }),
    ...(input.text !== undefined && { text: input.text }),
    ...(input.html !== undefined && { html: input.html }),
    ...(input.inReplyTo !== undefined && { inReplyTo: input.inReplyTo }),
    ...(input.references !== undefined && { references: input.references }),
    ...(input.headers !== undefined && { headers: input.headers }),
    ...(input.attachments !== undefined && { attachments: input.attachments }),
  };

  const composer = new MailComposer(options);
  const message = composer.compile();
  // Drafts and Sent copies need the Bcc header: imap_send_draft reads its
  // recipients back from it.
  message.keepBcc = true;
  return await message.build();
}

/**
 * Remove Bcc headers from a raw message. Everything that leaves the mailbox
 * must go through this, or hidden recipients become visible to everyone.
 */
export function stripBcc(raw: Buffer): Buffer {
  const text = raw.toString('latin1'); // 1 char = 1 byte, so the body survives untouched
  const blank = /\r?\n\r?\n/.exec(text);
  const end = blank ? blank.index + blank[0].length : text.length;
  const headers = text.slice(0, end);
  const stripped = headers.replace(
    /^(?:resent-)?bcc[ \t]*:[^\n]*(?:\n[ \t][^\n]*)*(?:\n|$)/gim,
    '',
  );
  if (stripped === headers) return raw;
  return Buffer.concat([Buffer.from(stripped, 'latin1'), raw.subarray(end)]);
}

/** nodemailer leaves an entry it cannot parse out of the headers without an error. */
function assertAddresses(input: BuildMessageInput): void {
  for (const field of ['from', 'to', 'cc', 'bcc'] as const) {
    for (const value of [input[field] ?? []].flat()) {
      const parsed = addressparser(value, { flatten: true });
      if (parsed.some((a) => a.address === '')) {
        throw new ToolInputError(
          `Invalid address in \`${field}\`: ${value}. Use "user@example.com" or "Name <user@example.com>".`,
        );
      }
    }
  }
}
