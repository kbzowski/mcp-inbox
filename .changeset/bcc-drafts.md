---
'@kbzowski/mcp-inbox': patch
---

Fix Bcc handling. Drafts now keep their Bcc recipients, so `imap_send_draft` delivers to them, and `imap_get_draft` shows them. Sending a draft written in another mail client no longer reveals its Bcc header to the other recipients, and neither does forwarding a message from Sent. Sent copies now record the Bcc.
