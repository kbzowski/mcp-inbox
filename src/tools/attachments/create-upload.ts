import { z } from 'zod';
import { defineTool } from '../define-tool';
import { ToolInputError } from '../../errors/types';

const Input = z.object({
  filename: z.string().min(1).describe('Name the recipient sees, e.g. "invoice.pdf".'),
  content_type: z
    .string()
    .min(1)
    .optional()
    .describe('MIME type. Omit to let the type be derived from `filename`.'),
});

export const createUploadTool = defineTool({
  name: 'imap_create_upload',
  description:
    'Get a one-time URL to upload an attachment without passing its bytes through the model context. PUT the file there (e.g. `curl -T file URL`), then pass `{ "upload_id": ... }` in `attachments` of imap_send_email, imap_reply, imap_forward, imap_create_draft or imap_update_draft. The file is deleted once the message is sent or saved, or after an hour. HTTP transport only.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: Input,
  handler: (args, ctx) => {
    if (!ctx.uploads) {
      throw new ToolInputError(
        'imap_create_upload needs the HTTP transport (MCP_HTTP_PORT). Over stdio, pass the file as `content_base64` in `attachments`.',
      );
    }
    const upload = ctx.uploads.create(args.filename, args.content_type);
    const expires = new Date(upload.expiresAt).toISOString();
    return Promise.resolve({
      content: [
        {
          type: 'text',
          text: `Upload the file with:\n\ncurl -sSf -T <path-to-file> '${upload.url}'\n\nThen attach it with {"upload_id": "${upload.id}"}. The URL accepts one PUT of up to 25 MB until ${expires}.`,
        },
      ],
      structuredContent: {
        upload_id: upload.id,
        url: upload.url,
        method: 'PUT',
        expires_at: expires,
      },
    });
  },
});
