---
'@kbzowski/mcp-inbox': minor
---

Move to MCP TypeScript SDK v2 (`@modelcontextprotocol/server` + `@modelcontextprotocol/node`, replacing `@modelcontextprotocol/sdk`). The server now speaks the 2026-07-28 protocol to clients that negotiate it, over both stdio and HTTP, and keeps serving 2025-era clients unchanged. Over HTTP, 2025-era requests are now answered as an SSE stream instead of a single JSON body; standard MCP clients accept both.
