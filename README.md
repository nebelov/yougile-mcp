# @nebelov/yougile-mcp

[![npm version](https://img.shields.io/npm/v/@nebelov/yougile-mcp.svg)](https://www.npmjs.com/package/@nebelov/yougile-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18-brightgreen)](https://nodejs.org/)

MCP server for [YouGile](https://yougile.com) project management. **68 tools** covering almost all of YouGile API v2 (not exposed: API key management, single sticker-state reads).

Works with **Claude**, **ChatGPT**, **Gemini CLI**, **VS Code**, **Cursor**, and any MCP-compatible client.

[README on Russian / README на русском](docs/README.ru.md)

<p align="center">
  <img src="https://raw.githubusercontent.com/nebelov/yougile-mcp/main/assets/demo.gif" alt="AI autonomously creates a full project structure in YouGile via MCP" width="640">
  <br>
  <em>AI agent creates project, boards, columns, and tasks with rich descriptions — all via MCP</em>
</p>

## Quick Start

### Auto-setup (recommended)

```bash
npx @nebelov/yougile-mcp --setup
```

Logs you into YouGile, gets an API key, and writes the config for your AI tool.

### Manual setup

1. Get an API key from YouGile (Settings > API or `POST /auth/keys`)
2. Add to your AI tool config:

**Claude Code** (`~/.claude.json`):
```json
{
  "mcpServers": {
    "yougile": {
      "command": "npx",
      "args": ["-y", "@nebelov/yougile-mcp"],
      "env": { "YOUGILE_API_KEY": "your-key" }
    }
  }
}
```

**Claude Desktop** (`claude_desktop_config.json`):
```json
{
  "mcpServers": {
    "yougile": {
      "command": "npx",
      "args": ["-y", "@nebelov/yougile-mcp"],
      "env": { "YOUGILE_API_KEY": "your-key" }
    }
  }
}
```

**Gemini CLI** (`~/.gemini/settings.json`):
```json
{
  "mcpServers": {
    "yougile": {
      "command": "npx",
      "args": ["-y", "@nebelov/yougile-mcp"],
      "env": { "YOUGILE_API_KEY": "your-key" }
    }
  }
}
```

**VS Code** (`.vscode/mcp.json`):
```json
{
  "mcpServers": {
    "yougile": {
      "command": "npx",
      "args": ["-y", "@nebelov/yougile-mcp"],
      "env": { "YOUGILE_API_KEY": "your-key" }
    }
  }
}
```

## ChatGPT Setup

### Option A: Hosted (recommended)

Use the hosted server at `you-mcp.com` — no installation needed.

**In ChatGPT (web):**
1. Settings > Apps & Connectors > Advanced > **Developer Mode** ON
2. Click **Create** > paste `https://you-mcp.com/mcp` > Save
3. Open any chat > click **+** > More > Developer Mode > enable your connector
4. ChatGPT will redirect you to login with your YouGile email and password
5. The login page sends your email and password to YouGile through the hosted server's proxy to get an API key; the password is not stored

### Option B: Self-hosted

The HTTP mode is plain HTTP for clients on the same machine: it listens on `127.0.0.1` and rejects foreign `Host`/`Origin` headers.

For remote access put an HTTPS reverse proxy (TLS) on the same host in front of it, keep `MCP_HTTP_HOST` at `127.0.0.1` so the HTTP port stays closed to the network, and set `MCP_HTTP_TOKEN=<long random secret>` (clients send `Authorization: Bearer <secret>`).

> **Never expose the HTTP port or a public tunnel (ngrok etc.) directly:** the token and your data travel unencrypted, and without the token anyone with the URL gets full access to your YouGile account. ChatGPT connectors cannot send a custom token, so for ChatGPT use Option A.

## Available Tools (68)

| Module | Tools | Description |
|--------|-------|-------------|
| projects | 4 | list, get, create, update |
| boards | 5 | list, get, create, update, permissions |
| columns | 4 | list, get, create, update |
| tasks | 8 | list (fields, filters), get (long description in parts), create, update, append to description, change log, get/set chat-subscribers |
| chat | 10 | messages (list, send, get, update label/reactions, delete, typing) + group chats (list, get, create, update) |
| users | 8 | list, get, me, invite, update, delete, set/clear my status |
| company | 2 | get, update |
| departments | 4 | list, get, create, update |
| project-roles | 5 | list, get, create, update, delete |
| string-stickers | 6 | CRUD + create/update state |
| sprint-stickers | 6 | CRUD + create/update state |
| webhooks | 3 | list, create, update |
| files | 1 | upload a file and verify the stored copy |
| crm | 2 | create contact person, find contact by messenger chat |

## Bundled Skill

The package includes `skill/SKILL.md` — a best-practices guide for working with YouGile through AI. Copy it to your project or Claude Code skills directory for better task management.

## API Patterns

- **Soft delete**: `PUT {deleted: true}` for projects, boards, columns, tasks, departments, stickers and their states, group chats, webhooks and messages. Hard `DELETE` exists only for project roles, removing a user and clearing your status.
- **Pagination**: `{paging: {count, limit, offset, next}, content: [...]}`. Exception: `/webhooks` returns raw array.
- **Big answers**: lists that do not fit stay valid JSON with `truncated.nextOffset`; a task or message bigger than the limit comes as pages of its JSON (`jsonChunk` + `jsonPart.nextOffset`, `pageOffset`). Replacing a description needs the hash of the text you read, and making it shorter needs `allowShrink`.
- **Sticker fields**: Use `name` (not `title`) for stickers and states.
- **Task assigned**: Array of UUIDs `["uuid1", "uuid2"]`, not an object.
- **Chat messages**: text cannot be edited; label, reactions (`react` must be an array) and deletion can.
- **State IDs**: 12-char hex strings (not UUID).
- **Rate limit**: 50 requests/min per company; 429 is retried up to 3 times.

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `YOUGILE_API_KEY` | Yes | YouGile API key |
| `YOUGILE_API_HOST_URL` | No | Custom API URL (default: `https://yougile.com/api-v2`) |
| `YOUGILE_MCP_CHAR_LIMIT` | No | Max characters in one tool answer (default: 25000) |
| `MCP_HTTP_HOST` | No | HTTP mode bind address (default `127.0.0.1`, non-local Host/Origin headers are rejected). Any other address requires `MCP_HTTP_TOKEN` |
| `MCP_HTTP_TOKEN` | No | HTTP mode: require `Authorization: Bearer <token>` on `/mcp` |
| `YOUGILE_UPLOAD_DIRS` | No | Folders (separated by `:`) from which `yougile_upload_file` may read local files; empty = local paths disabled |

## Development

```bash
git clone https://github.com/nebelov/yougile-mcp
cd yougile-mcp
npm install
npm run dev
```

## License

MIT
