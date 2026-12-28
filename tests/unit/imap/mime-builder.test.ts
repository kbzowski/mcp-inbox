import { describe, it, expect } from 'vitest';
import { simpleParser, type AddressObject } from 'mailparser';
import { buildRawMessage, stripBcc } from '../../../src/imap/mime-builder';

/** Narrow mailparser's `AddressObject | AddressObject[]` to a text blob. */
function addrText(a: AddressObject | AddressObject[] | undefined): string {
  if (!a) return '';
  return Array.isArray(a) ? a.map((x) => x.text).join(', ') : a.text;
}

/**
 * Round-trip tests: build a message with nodemailer, parse it back with
 * mailparser, and assert the fields survive intact. This catches encoding
 * regressions for non-ASCII subjects, long bodies, threading headers, etc.
 */
describe('buildRawMessage', () => {
  it('produces a parseable RFC 2822 buffer for a plain-text message', async () => {
    const raw = await buildRawMessage({
      from: 'alice@example.com',
      to: 'bob@example.com',
      subject: 'Hello',
      text: 'Hi Bob.',
    });

    expect(Buffer.isBuffer(raw)).toBe(true);

    const parsed = await simpleParser(raw);
    expect(addrText(parsed.from)).toContain('alice@example.com');
    expect(addrText(parsed.to)).toContain('bob@example.com');
    expect(parsed.subject).toBe('Hello');
    expect(parsed.text?.trim()).toBe('Hi Bob.');
  });

  it('round-trips non-ASCII subjects (RFC 2047 encoded-word)', async () => {
    // The v1 code path built headers by string concat, which silently
    // mangled non-ASCII. Nodemailer emits `=?utf-8?B?...?=` correctly.
    const raw = await buildRawMessage({
      from: 'alice@example.com',
      to: 'bob@example.com',
      subject: 'Faktura za kwiecień - 🧾 #12/2026',
      text: 'Szczegóły w załączeniu.',
    });

    const parsed = await simpleParser(raw);
    expect(parsed.subject).toBe('Faktura za kwiecień - 🧾 #12/2026');
    expect(parsed.text?.trim()).toBe('Szczegóły w załączeniu.');
  });

  it('preserves threading headers required for replies', async () => {
    const raw = await buildRawMessage({
      from: 'alice@example.com',
      to: 'bob@example.com',
      subject: 'Re: Budget',
      text: 'Looks good.',
      inReplyTo: '<original-message-id@example.com>',
      references: ['<earlier@example.com>', '<original-message-id@example.com>'],
    });

    const parsed = await simpleParser(raw);
    expect(parsed.inReplyTo).toBe('<original-message-id@example.com>');
    // mailparser returns `references` as string or string[]; normalize.
    const refs = Array.isArray(parsed.references) ? parsed.references : [parsed.references];
    expect(refs).toContain('<original-message-id@example.com>');
    expect(refs).toContain('<earlier@example.com>');
  });

  it('builds multipart/alternative when both text and html are provided', async () => {
    const raw = await buildRawMessage({
      from: 'alice@example.com',
      to: 'bob@example.com',
      subject: 'Both',
      text: 'plain version',
      html: '<p>html version</p>',
    });

    const parsed = await simpleParser(raw);
    expect(parsed.text?.trim()).toBe('plain version');
    expect(parsed.html).toContain('html version');
  });

  it('handles multiple recipients in to/cc', async () => {
    const raw = await buildRawMessage({
      from: 'alice@example.com',
      to: ['bob@example.com', 'carol@example.com'],
      cc: 'dave@example.com',
      subject: 'Team update',
      text: 'hi all',
    });

    const parsed = await simpleParser(raw);
    expect(addrText(parsed.to)).toContain('bob@example.com');
    expect(addrText(parsed.to)).toContain('carol@example.com');
    expect(addrText(parsed.cc)).toContain('dave@example.com');
  });

  it('attaches a message/rfc822 part as a downloadable .eml', async () => {
    const inner = await buildRawMessage({
      from: 'carol@example.com',
      to: 'alice@example.com',
      subject: 'Invoice',
      text: 'see attached',
    });

    const raw = await buildRawMessage({
      from: 'alice@example.com',
      to: 'bob@example.com',
      subject: 'Fwd: Invoice',
      text: 'FYI',
      attachments: [
        {
          filename: 'Invoice.eml',
          content: inner,
          contentType: 'message/rfc822',
          contentDisposition: 'attachment',
        },
      ],
    });

    expect(raw.toString('utf8')).toContain('Content-Disposition: attachment');

    const parsed = await simpleParser(raw);
    const att = parsed.attachments.find((a) => a.contentType === 'message/rfc822');
    expect(att?.filename).toBe('Invoice.eml');

    const reparsed = await simpleParser(att!.content);
    expect(reparsed.subject).toBe('Invoice');
    expect(addrText(reparsed.from)).toContain('carol@example.com');
  });

  it('keeps text and html bodies alongside an attachment', async () => {
    const raw = await buildRawMessage({
      from: 'alice@example.com',
      to: 'bob@example.com',
      subject: 'Both plus file',
      text: 'plain version',
      html: '<p>html version</p>',
      attachments: [{ filename: 'note.txt', content: Buffer.from('hello') }],
    });

    const parsed = await simpleParser(raw);
    expect(parsed.text?.trim()).toBe('plain version');
    expect(parsed.html).toContain('html version');
    expect(parsed.attachments.find((a) => a.filename === 'note.txt')?.content.toString()).toBe(
      'hello',
    );
  });

  it('auto-generates a Message-ID', async () => {
    const raw = await buildRawMessage({
      from: 'alice@example.com',
      to: 'bob@example.com',
      subject: 'Test',
      text: 'body',
    });
    const parsed = await simpleParser(raw);
    expect(parsed.messageId).toMatch(/^<.+@.+>$/);
  });

  it.each([
    ['to', { to: ['bob@example.com', 'bob@example.com Bob'] }],
    ['cc', { to: 'bob@example.com', cc: 'bob@example.com, nobody' }],
    ['bcc', { to: 'bob@example.com', bcc: 'nobody' }],
  ])('rejects an unparseable address in %s instead of dropping it', async (field, addrs) => {
    await expect(
      buildRawMessage({ from: 'alice@example.com', subject: 'x', text: 'x', ...addrs }),
    ).rejects.toThrow(`\`${field}\``);
  });

  it('accepts lists, names and groups', async () => {
    const raw = await buildRawMessage({
      from: 'Alice <alice@example.com>',
      to: 'bob@example.com, Carol <carol@example.com>',
      cc: 'team: dan@example.com, eve@example.com;',
      subject: 'x',
      text: 'x',
    });
    expect(raw.toString()).toMatch(/^To: bob@example\.com, Carol <carol@example\.com>\r$/m);
  });

  it('keeps Cc and Bcc in the built message', async () => {
    const parsed = await simpleParser(
      await buildRawMessage({
        from: 'alice@example.com',
        to: 'bob@example.com',
        cc: ['carol@example.com', 'Dan <dan@example.com>'],
        bcc: 'hidden@example.com',
        subject: 'x',
        text: 'x',
      }),
    );
    expect(addrText(parsed.cc)).toBe('carol@example.com, "Dan" <dan@example.com>');
    expect(addrText(parsed.bcc)).toBe('hidden@example.com');
  });
});

describe('stripBcc', () => {
  it.each(['\r\n', '\n'])('removes folded and repeated Bcc headers only (%j)', (nl) => {
    const raw = [
      'BCC: a@x.pl,',
      ' b@x.pl,',
      '\tc@x.pl',
      'To: d@x.pl',
      'Resent-Bcc: e@x.pl',
      'X-Bcc: keep',
      'Bcc : f@x.pl',
      '',
      'Bcc: body text żółw',
    ].join(nl);
    expect(stripBcc(Buffer.from(raw)).toString()).toBe(
      ['To: d@x.pl', 'X-Bcc: keep', '', 'Bcc: body text żółw'].join(nl),
    );
  });

  it('returns a message without Bcc untouched', () => {
    const raw = Buffer.from('To: d@x.pl\r\n\r\nBcc: body\r\n');
    expect(stripBcc(raw)).toBe(raw);
  });
});
