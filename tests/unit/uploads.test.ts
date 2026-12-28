import { describe, it, expect, vi } from 'vitest';
import { MAX_UPLOAD_BYTES, UploadStore } from '@/uploads';
import { sendEmailTool } from '@/tools/send/send-email';
import type { ToolContext } from '@/tools/define-tool';

function readyUpload(store: UploadStore, bytes = 'data'): string {
  const { id } = store.create('f.pdf', undefined);
  expect(store.claim(id)).toBe(true);
  expect(store.commit(id, Buffer.from(bytes))).toBe(true);
  return id;
}

describe('UploadStore', () => {
  it('hands out unguessable ids under the public base URL', () => {
    const store = new UploadStore('https://mail.example');
    const a = store.create('a.pdf', undefined);
    const b = store.create('a.pdf', undefined);
    expect(a.id).not.toBe(b.id);
    expect(a.id.length).toBeGreaterThanOrEqual(32);
    expect(a.url).toBe(`https://mail.example/uploads/${a.id}`);
  });

  it('accepts exactly one PUT per id', () => {
    const store = new UploadStore('http://x');
    const { id } = store.create('a.pdf', undefined);
    expect(store.claim(id)).toBe(true);
    expect(store.claim(id)).toBe(false);
    expect(store.commit(id, Buffer.from('x'))).toBe(true);
    expect(store.claim(id)).toBe(false);
    expect(store.claim('nope')).toBe(false);
  });

  it('refuses an id whose file has not arrived yet', () => {
    const store = new UploadStore('http://x');
    const { id } = store.create('a.pdf', undefined);
    expect(() => store.attachment(id)).toThrow(/has no file yet/);
  });

  it('expires pending slots after 15 minutes and uploaded files after an hour', () => {
    let now = 0;
    const store = new UploadStore('http://x', () => now);
    const pending = store.create('a.pdf', undefined).id;
    const ready = readyUpload(store);
    now = 15 * 60_000;
    expect(store.claim(pending)).toBe(false);
    expect(store.attachment(ready).content.toString()).toBe('data');
    now = 60 * 60_000;
    expect(() => store.attachment(ready)).toThrow(/Unknown or expired/);
  });

  it('caps the memory held across uploads', () => {
    const store = new UploadStore('http://x');
    const big = Buffer.alloc(MAX_UPLOAD_BYTES);
    const fill = () => {
      const { id } = store.create('f.pdf', undefined);
      store.claim(id);
      return { id, ok: store.commit(id, big) };
    };
    for (let i = 0; i < 8; i++) expect(fill().ok).toBe(true);
    const { id, ok } = fill();
    expect(ok).toBe(false);
    expect(store.claim(id)).toBe(false);
  });
});

function ctxWith(store: UploadStore, sendRaw: () => Promise<unknown>): ToolContext {
  return {
    uploads: store,
    defaults: { fromAddress: 'me@example.com' },
    smtp: { sendRaw },
    imap: {
      folderList: () => Promise.resolve([{ path: 'Sent', specialUse: '\\Sent' }]),
      connection: () => Promise.resolve({ append: () => Promise.resolve({ uid: 1 }) }),
    },
  } as unknown as ToolContext;
}
const args = (id: string) => ({
  to: 'you@example.com',
  subject: 's',
  attachments: [{ upload_id: id }],
});

describe('upload cleanup after sending', () => {
  it('deletes the upload once the message is sent', async () => {
    const store = new UploadStore('http://x');
    const id = readyUpload(store);
    await sendEmailTool.handler(
      args(id),
      ctxWith(store, () => Promise.resolve({ messageId: '<m>' })),
    );
    expect(() => store.attachment(id)).toThrow(/Unknown or expired/);
  });

  it('keeps the upload when the send fails, so a retry needs no re-upload', async () => {
    const store = new UploadStore('http://x');
    const id = readyUpload(store);
    const ctx = ctxWith(store, vi.fn().mockRejectedValue(new Error('smtp down')));
    await expect(sendEmailTool.handler(args(id), ctx)).rejects.toThrow('smtp down');
    expect(store.attachment(id).content.toString()).toBe('data');
  });
});
