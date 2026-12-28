import { z } from 'zod';
import type { MessageAttachment } from '../imap/mime-builder';
import { ToolInputError } from '../errors/types';
import type { UploadStore } from '../uploads';

export const AddressList = z.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(500)]);

const InlineAttachment = z.object({
  filename: z.string().min(1).describe('Name the recipient sees, e.g. "invoice.pdf".'),
  content_base64: z
    .base64()
    .describe(
      'Base64-encoded file bytes. These pass through the model context, so a 2 MB PDF costs roughly 2.7M characters - prefer `upload_id` (imap_create_upload) for files, or imap_forward when relaying a file you did not create.',
    ),
  content_type: z
    .string()
    .min(1)
    .optional()
    .describe('MIME type. Omit to let the type be derived from `filename`.'),
});

const UploadedAttachment = z.object({
  upload_id: z
    .string()
    .min(1)
    .describe(
      'ID from imap_create_upload, after the file was PUT to its URL. The bytes never pass through the model context.',
    ),
});

export const AttachmentInput = z.union([InlineAttachment, UploadedAttachment]);

export const AttachmentList = z.array(AttachmentInput).max(20).optional();

type Attachments = z.infer<typeof AttachmentInput>[] | undefined;

export function toMessageAttachments(
  input: Attachments,
  uploads: UploadStore | null,
): MessageAttachment[] | undefined {
  if (input === undefined) return undefined;
  return input.map((a) => {
    if ('upload_id' in a) {
      if (!uploads) {
        throw new ToolInputError(
          '`upload_id` needs the HTTP transport (MCP_HTTP_PORT). Over stdio, pass the file as `content_base64`.',
        );
      }
      return uploads.attachment(a.upload_id);
    }
    return {
      filename: a.filename,
      content: Buffer.from(a.content_base64, 'base64'),
      ...(a.content_type !== undefined && { contentType: a.content_type }),
    };
  });
}

/** Call only once the message is sent or saved: a failed attempt keeps the upload for a retry. */
export function releaseUploads(input: Attachments, uploads: UploadStore | null): void {
  uploads?.delete(input?.flatMap((a) => ('upload_id' in a ? [a.upload_id] : [])) ?? []);
}
