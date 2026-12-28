---
'@kbzowski/mcp-inbox': minor
---

Attachments without base64 in the model context. Over HTTP, `imap_create_upload` returns a one-time URL; upload the file with `curl -T file URL` and pass `{ "upload_id": ... }` in `attachments` of `imap_send_email`, `imap_reply`, `imap_forward`, `imap_create_draft` or `imap_update_draft`. Up to 25 MB per file, held in memory and deleted once the message is sent or saved, or after an hour. Set `MCP_PUBLIC_URL` when clients reach the server elsewhere than `http://127.0.0.1:<port>`.
