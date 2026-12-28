import { describe, it, expect, vi } from 'vitest';
import { sendDraftTool } from '@/tools/send/send-draft';
import type { ToolContext } from '@/tools/define-tool';

describe('imap_send_draft', () => {
  it.each([
    ['recipient', 'From: me@example.com\r\nTo: ok@example.com, bad@example.com Bob\r\n'],
    ['sender', 'From: me@example.com Me\r\nTo: ok@example.com\r\n'],
  ])('refuses a draft with an unparseable %s', async (_name, headers) => {
    const sendRaw = vi.fn();
    const release = vi.fn();
    const ctx = {
      imap: {
        connection: () =>
          Promise.resolve({
            getMailboxLock: () => Promise.resolve({ release }),
            fetchOne: () =>
              Promise.resolve({ source: Buffer.from(`${headers}Subject: x\r\n\r\nbody\r\n`) }),
          }),
      },
      smtp: { sendRaw },
      defaults: { fromAddress: 'me@example.com' },
    } as unknown as ToolContext;

    await expect(sendDraftTool.handler({ uid: 1, folder: 'Drafts' }, ctx)).rejects.toThrow(
      /invalid sender or recipient/,
    );
    expect(sendRaw).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalled();
  });
});
