# seeed-embedded-mcp

Federated MCP server and index pipeline for the Seeed Studio embedded product line (XIAO, Grove, ePaper / reTerminal E, LCD / reTerminal D, SenseCAP Indicator, Wio Terminal, Seeeduino, mmWave Radar, and IoT Button).

This repository stores the registry, manifest schema, sync pipeline, and MCP server. Product documentation stays in `Seeed-Studio/wiki-documents`, and firmware/demo source code stays in each product's own GitHub repository.

## Directory Layout

- `registry/sources.json` — Registered Wiki `llms*.txt` indexes, GitHub discovery rules, and the 13 indexed repositories.
- `schema/seeed-demo.schema.json` — JSON Schema for optional per-repository `seeed-demo.json` manifests.
- `scripts/sync.mjs` — Builds `data/index.json` from Wiki `llms*.txt` files and registered GitHub repositories (git tree, README, `AGENTS.md`/`CLAUDE.md`, `.agents/skills/**/SKILL.md`, and discovered example directories).
- `src/store.mjs` — Local search engine and allowlisted file fetcher.
- `src/index.mjs` — Stdio MCP server built with `@modelcontextprotocol/sdk`.
- `tests/mcp.test.mjs` — End-to-end stdio MCP client integration tests.
- `docs/CONTRIBUTING-DEMO.md` — Contributor guide for demo repository owners.

## MCP Tools

| Tool | Purpose |
| :--- | :--- |
| `search_docs` | Search indexed Wiki English `.md` docs by hardware, chip, sensor, or topic (optionally filtered by `productLine`). |
| `get_guardrails` | Retrieve hardware guardrails from Wiki `llms*.txt` plus matching repository `AGENTS.md`/`CLAUDE.md` guidance. |
| `search_demos` | Search discovered demo/example directories across registered GitHub repositories by query, `product`, `framework`, or `repo`. |
| `get_repo_overview` | List all registered repositories or inspect one repository's README excerpt, agent instructions, bundled skills, and sample demos. |
| `fetch_file` | Read full text from an allowlisted `wiki.seeedstudio.com` `.md` / `llms*.txt` URL or a file inside a registered GitHub repository. |

## Registered Repositories

- `Seeed-Studio/OSHW-XIAO-Series`
- `Seeed-Studio/OSHW-XIAO-Debug-Mate`
- `Seeed-Studio/OSHW-SenseCAP-Watcher`
- `Seeed-Projects/OSHW-reTerminal-Sticky`
- `Seeed-Projects/OSHW-reTerminal-Series-E-D`
- `Seeed-Projects/OSHW-XIAO-Series`
- `Seeed-Projects/Seeed-Homeassistant-Discovery`
- `limengdu/Seeed-Zephyr-Project`
- `Seeed-Studio/Seeed_GFX2`
- `Seeed-Studio/xiao-esphome-projects`
- `Seeed-Studio/micropython-seeed-boards`
- `Seeed-Studio/platform-seeedboards`
- `Seeed-Studio/xiao-assistant`

## Local Setup and Verification

Requires Node.js 20 or newer.

```bash
npm install        # Install @modelcontextprotocol/sdk
npm run validate   # Validate registry/sources.json, schema, and local Wiki indexes
npm run sync       # Refresh data/index.json from Wiki indexes and GitHub repos
npm run check      # Print index and server status summary
npm test           # Run end-to-end stdio MCP client integration tests
```

## Connect to Local AI Clients

Replace `/Users/mengdu/Documents/seeed-embedded-mcp` with your local clone path.

### Claude Code

```bash
claude mcp add seeed-embedded -- node /Users/mengdu/Documents/seeed-embedded-mcp/src/index.mjs
```

### Cursor / VS Code / Generic MCP JSON

```json
{
  "mcpServers": {
    "seeed-embedded": {
      "command": "node",
      "args": ["/Users/mengdu/Documents/seeed-embedded-mcp/src/index.mjs"]
    }
  }
}
```
