---
'@kbzowski/mcp-inbox': patch
---

Security updates: nodemailer 11.4.1, mailparser 3.15.15 and imapflow 2.15.2 (recipient misrouting, denial of service from crafted HTML or a hostile server). An address that cannot be parsed, such as `bob@example.com Bob`, is now refused with an error naming the field instead of being left out of the message, and `imap_send_draft` refuses a draft that contains one. The OS name and version that newer imapflow reports to the mail server are switched off.
