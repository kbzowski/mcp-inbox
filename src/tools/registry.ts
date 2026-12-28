import { z } from 'zod';
import type { Tool } from '@modelcontextprotocol/server';
import type { ToolDefinition } from './define-tool';
import { listFoldersTool } from './folders/list-folders';
import { listEmailsTool } from './emails/list-emails';
import { getEmailTool } from './emails/get-email';
import { searchEmailsTool } from './emails/search-emails';
import { semanticSearchTool } from './emails/semantic-search';
import { indexFolderTool } from './emails/index-folder';
import { markReadTool, markUnreadTool } from './emails/mark-read';
import { markReadMultipleTool, markUnreadMultipleTool } from './emails/mark-read-multiple';
import { setFlagsTool } from './emails/set-flags';
import { moveToFolderTool } from './emails/move-to-folder';
import { moveMultipleTool } from './emails/move-multiple';
import { deleteEmailTool } from './emails/delete-email';
import { deleteMultipleTool } from './emails/delete-multiple';
import { listDraftsTool } from './drafts/list-drafts';
import { getDraftTool } from './drafts/get-draft';
import { createDraftTool } from './drafts/create-draft';
import { updateDraftTool } from './drafts/update-draft';
import { sendEmailTool } from './send/send-email';
import { sendDraftTool } from './send/send-draft';
import { replyTool } from './send/reply';
import { forwardTool } from './send/forward';
import { getAttachmentTool } from './attachments/get-attachment';
import { createUploadTool } from './attachments/create-upload';

/**
 * Every tool that exists. Adding a tool means importing it here and
 * appending the reference. The MCP dispatcher iterates this array to
 * populate ListTools responses and to route CallTool requests - no
 * other wiring needed.
 */
export const tools: readonly ToolDefinition[] = [
  // Read
  listFoldersTool,
  listEmailsTool,
  getEmailTool,
  searchEmailsTool,
  listDraftsTool,
  getDraftTool,
  // Semantic search (opt-in per folder, needs IMAP_EMBEDDINGS_BASE_URL)
  indexFolderTool,
  semanticSearchTool,
  // Write (flag + move + delete)
  markReadTool,
  markUnreadTool,
  setFlagsTool,
  moveToFolderTool,
  deleteEmailTool,
  // Bulk variants of the same (one IMAP round-trip for N UIDs)
  markReadMultipleTool,
  markUnreadMultipleTool,
  moveMultipleTool,
  deleteMultipleTool,
  // Drafts (compose)
  createDraftTool,
  updateDraftTool,
  // Send (SMTP)
  sendEmailTool,
  sendDraftTool,
  replyTool,
  forwardTool,
  // Attachments (transient, memory-only)
  getAttachmentTool,
  createUploadTool,
];

export function findTool(name: string): ToolDefinition | undefined {
  return tools.find((t) => t.name === name);
}

/**
 * Shape each tool for the MCP ListTools response. `inputSchema` is a
 * JSON Schema derived from the tool's Zod schema - single source of
 * truth, no hand-written JSON Schema duplication.
 */
export interface McpToolEntry {
  name: string;
  description: string;
  inputSchema: Tool['inputSchema'];
  annotations: ToolDefinition['annotations'];
}

export function listToolEntries(): McpToolEntry[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    // `unrepresentable: 'any'` is needed because some schemas use
    // `z.coerce.date()` (which has no JSON Schema equivalent). With
    // this setting, such types become `{}` (matches anything) in the
    // exposed inputSchema, and the real validation still happens on
    // the Zod side inside the CallTool dispatcher.
    inputSchema: z.toJSONSchema(t.inputSchema, {
      target: 'draft-7',
      unrepresentable: 'any',
    }) as Tool['inputSchema'],
    annotations: t.annotations,
  }));
}
