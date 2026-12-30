# seeed-embedded-mcp

Federated MCP server and index pipeline for the Seeed Studio embedded product line (XIAO, Grove, ePaper / reTerminal E, LCD / reTerminal D, SenseCAP Indicator, Wio Terminal, Seeeduino, mmWave Radar, and IoT Button).

This repository stores the registry, manifest schema, sync pipeline, and MCP server. Product documentation stays in `Seeed-Studio/wiki-documents`, and firmware/demo source code stays in each product's own GitHub repository.

## Directory Layout

- `registry/sources.json` — Registered Wiki `llms*.txt` indexes, GitHub discovery rules, and the 13 indexed repositories.
- `schema/seeed-embedded.schema.json` — JSON Schema for optional per-repository `seeed-embedded.json` manifests.
- `scripts/` — Index sync pipeline (`sync.mjs`) and manifest validator (`validate-manifest.mjs`).
- `src/store.mjs` — Local search engine and allowlisted file fetcher.
- `src/hardware-profiles.mjs` — USB VID/PID board fingerprints, built-in preflight rules, and crash log signatures.
- `src/debug.mjs` — Opt-in local Debug Loop tools (`inspect_hardware`, `preflight_check`, `build_firmware`, `flash_and_monitor`, `diagnose_failure`).
- `src/index.mjs` — Stdio MCP server built with `@modelcontextprotocol/sdk` (read-only by default; Debug Loop enabled with `--enable-debug`).
- `tests/` — End-to-end stdio MCP client tests (`mcp.test.mjs`) and manifest validator tests (`manifest.test.mjs`).
- `.github/workflows/` — Automated CI (`ci.yml`) and daily index refresh (`sync-index.yml`).
- `.agents/skills/seeed-embedded-mcp/SKILL.md` — Shared skill for generating, validating, and registering `seeed-embedded.json` manifests.
- `docs/CONTRIBUTING-REPO.md` — Contributor guide for repository owners.

## MCP Tools

| Tool | Purpose |
| :--- | :--- |
| `search_docs` | Search indexed Wiki English `.md` docs by hardware, chip, sensor, or topic (optionally filtered by `productLine`). |
| `get_guardrails` | Retrieve hardware guardrails from Wiki `llms*.txt` plus matching repository `AGENTS.md`/`CLAUDE.md` guidance. |
| `search_demos` | Search discovered demo/example directories across registered GitHub repositories by query, `product`, `framework`, or `repo`. |
| `get_repo_overview` | List all registered repositories or inspect one repository's README excerpt, agent instructions, bundled skills, and sample demos. |
| `fetch_file` | Read full text from an allowlisted `wiki.seeedstudio.com` `.md` / `llms*.txt` URL or a file inside a registered GitHub repository. |

### Opt-In Debug Loop Tools (`--enable-debug`)

By default the server runs in **read-only mode (5 tools)**. Start it with `--enable-debug` (or `SEEED_MCP_ENABLE_DEBUG=1`) and optionally `--workspace-root <dir>` to enable the 5 local hardware Debug Loop tools:

| Tool | Purpose |
| :--- | :--- |
| `inspect_hardware` | Detect connected USB serial ports/boards, installed CLI toolchains (`arduino-cli`, `idf.py`, `pio`, `esphome`, `esptool`, `pyserial`), and local project metadata. |
| `preflight_check` | Check local source/config files against built-in Seeed product rules and manifest `debug.preflightChecks` before compiling or flashing. |
| `build_firmware` | Run non-interactive firmware builds with a hard timeout and return structured compiler errors, warnings, and memory usage. |
| `flash_and_monitor` | Flash (optional) and capture bounded serial logs via `pyserial`, extract `[SEEED_DIAG]` fields, detect crashes/boot loops, and stop early on `readyPattern`. |
| `diagnose_failure` | Match compiler or serial logs against crash signatures, Wiki guardrails, and local `AGENTS.md` Known Pitfalls, returning fixes and a draft table row. |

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

## Connect to AI Clients

### Default Mode (Read-Only, 5 tools)

#### Claude Code

```bash
claude mcp add seeed-embedded -- npx -y github:Seeed-Projects/seeed-embedded-mcp
```

#### Cursor / VS Code / Generic MCP JSON

```json
{
  "mcpServers": {
    "seeed-embedded": {
      "command": "npx",
      "args": ["-y", "github:Seeed-Projects/seeed-embedded-mcp"]
    }
  }
}
```

### Debug Loop Mode (Opt-In, 10 tools)

Pass `--enable-debug` (and optionally `--workspace-root` to restrict local directory access):

```bash
claude mcp add seeed-embedded-debug -- npx -y github:Seeed-Projects/seeed-embedded-mcp --enable-debug --workspace-root /path/to/your/projects
```

```json
{
  "mcpServers": {
    "seeed-embedded": {
      "command": "npx",
      "args": [
        "-y",
        "github:Seeed-Projects/seeed-embedded-mcp",
        "--enable-debug",
        "--workspace-root",
        "/path/to/your/projects"
      ]
    }
  }
}
```

## Optional Firmware Heartbeat Convention

Firmware examples supporting automated serial verification can print structured diagnostics followed by `[BOOT_OK]`:

```text
[SEEED_DIAG] board=reterminal-e1001 fw=1.0.0
[SEEED_DIAG] bus=i2c0 found=0x51,0x5D
[SEEED_DIAG] display=ok driver=Seeed_GFX_520
[BOOT_OK]
```

### Local Clone

Replace `/path/to/seeed-embedded-mcp` with your local clone path:

```bash
claude mcp add seeed-embedded -- node /path/to/seeed-embedded-mcp/src/index.mjs
```

```json
{
  "mcpServers": {
    "seeed-embedded": {
      "command": "node",
      "args": ["/path/to/seeed-embedded-mcp/src/index.mjs"]
    }
  }
}
```
