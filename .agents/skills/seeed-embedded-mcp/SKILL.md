---
name: seeed-embedded-mcp
description: Generate, validate, and register a seeed-embedded.json manifest for a Seeed Studio embedded repository so seeed-embedded-mcp indexes it automatically, including optional debug configuration for the opt-in hardware debug loop (--enable-debug). Use when onboarding a repository to seeed-embedded-mcp, creating or validating seeed-embedded.json, adding the seeed-embedded-mcp GitHub topic, or coordinating AGENTS.md creation via write-agents-md.
---

Prepare a Seeed Studio embedded product or project repository for federated indexing by `Seeed-Projects/seeed-embedded-mcp`. Keep source code in the product repository and describe only verified facts drawn from files inside that repository.

## Workflow

### 1. Check eligibility before onboarding

Onboard only repositories that hold complete, reproducible firmware or code intended for external developers or recurring customer scenarios. Skip scratch experiments, work-in-progress dumps, and pure schematic or document backups.

### 2. Inspect the repository

Read the repository's existing files before writing any metadata:
- `README.md` (and `README-ZH.md` / `README_CN.md` if present)
- Build and board markers (`platformio.ini`, `CMakeLists.txt`, `prj.conf`, `sdkconfig.defaults`, `*.ino`, `*.yaml`, `*.py`, `library.json`, `platform.json`)
- Existing `AGENTS.md`, `CLAUDE.md`, and `.agents/skills/**/SKILL.md`
- Pin headers and hardware notes (for electrical, voltage, or library constraints)
- Serial and boot behavior (baud rate, UART role such as `usb-cdc` or `ch340-serial1`, bootloader entry sequence, and readiness log markers such as `[BOOT_OK]` or `[SEEED_DIAG]`)

Record only confirmed board IDs, entry directories, FQBNs, build commands, hardware guardrails, and debug settings. Flag missing details in your closing summary instead of guessing.

### 3. Create `seeed-embedded.json` at the repository root

Follow `seeed-embedded-mcp/schema/seeed-embedded.schema.json`.

Precision rules:
- Set `"scope": "single-project"` (default) whenever a repository builds one product or firmware so `seeed-embedded-mcp` indexes it as a single clean entry instead of fragmenting internal folders. Set `"scope": "collection"` only for multi-example repositories.
- Use the most specific lowercase kebab-case product ID(s) in `products` (e.g., `["xiao-esp32c5"]`, `["reterminal-e1001"]`) rather than broad family tags (`["xiao"]`) so unrelated product queries remain noise-free.

Required fields:
- `schemaVersion`: `"1.0"`
- `id`: lowercase kebab-case slug (e.g., `"reterminal-e1001-weather-dashboard"`)
- `title`: concise human-readable project title
- `summary`: 1-2 sentence summary stating the target hardware and functionality
- `products`: unique array of specific lowercase kebab-case product IDs
- `frameworks`: unique array from `arduino`, `esp-idf`, `esphome`, `platformio`, `micropython`, `circuitpython`, `zephyr`, `other`

Optional fields (include when verified):
- `scope`: `"single-project"` (default) or `"collection"`
- `entryDir`: relative directory where build commands run (no leading `/`, no `..`)
- `buildCommand`: exact verified build command
- `flashCommand`: exact verified upload/flash command
- `fqbn`: exact verified Arduino FQBN and options
- `wikiUrl`: official `https://wiki.seeedstudio.com/...` URL
- `guardrails`: verified electrical, pin, library, or revision constraints
- `keyFiles`: up to 5 concise relative paths worth exposing to AI assistants
- `tags`: concise lowercase topic keywords
- `debug`: optional hardware debug loop configuration for preflight checks, compilation, flashing, and serial boot verification:
  - `serialBaud`: integer from `300` to `4000000`
  - `readyPattern`: valid regular expression matched against serial output to confirm healthy boot (e.g., `"\\[BOOT_OK\\]"`)
  - `bootTimeoutSec`: integer from `1` to `120`
  - `uartRole`: one of `"usb-cdc"`, `"ch340-serial1"`, `"uart0"`, `"debug-mate"`, `"swd-rtt"`, `"other"`
  - `enterBootloader`: verified instructions for entering download/bootloader mode
  - `preflightChecks`: array of `{ type, value, reason }` rules where `type` is one of `require_flag`, `forbid_include`, `require_include`, `forbid_pattern`, `require_pattern`
  - `simCommand`: optional host simulation or unit-test command

Minimal example:

```json
{
  "schemaVersion": "1.0",
  "scope": "single-project",
  "id": "reterminal-e1001-weather-dashboard",
  "title": "reTerminal E1001 Weather Dashboard",
  "summary": "Low-power monochrome ePaper dashboard fetching weather data over Wi-Fi.",
  "products": ["reterminal-e1001"],
  "frameworks": ["arduino"],
  "entryDir": "examples/weather_dashboard",
  "buildCommand": "arduino-cli compile --fqbn esp32:esp32:XIAO_ESP32S3:PSRAM=opi .",
  "wikiUrl": "https://wiki.seeedstudio.com/getting_started_with_reterminal_e1001/",
  "guardrails": [
    "Enable OPI PSRAM when compiling for reTerminal E1001.",
    "Use Seeed_GxEPD2 or Seeed_GFX with driver ID 520."
  ],
  "keyFiles": [
    "README.md",
    "examples/weather_dashboard/weather_dashboard.ino"
  ],
  "tags": ["epaper", "weather", "wifi"],
  "debug": {
    "serialBaud": 115200,
    "readyPattern": "\\[BOOT_OK\\]",
    "bootTimeoutSec": 15,
    "uartRole": "ch340-serial1",
    "enterBootloader": "Hold BOOT, tap RESET, then release BOOT before flashing.",
    "preflightChecks": [
      {
        "type": "require_flag",
        "value": "PSRAM=opi",
        "reason": "reTerminal E1001 requires 8 MB OPI PSRAM enabled for display framebuffers."
      },
      {
        "type": "forbid_include",
        "value": "GxEPD2_BW.h",
        "reason": "Use Seeed_GxEPD2 or Seeed_GFX (driver ID 520) instead of upstream GxEPD2 headers."
      }
    ]
  }
}
```

### 4. Validate the manifest

Run the validator from your local clone of `seeed-embedded-mcp`:

```bash
npm --prefix <path-to-seeed-embedded-mcp> run validate-manifest -- ./seeed-embedded.json
```

Fix every reported error before proceeding.

### 5. Author `AGENTS.md` and `CLAUDE.md` with `write-agents-md`

When the repository needs an `AGENTS.md` (or an audit/update of an existing one), invoke the `write-agents-md` skill rather than drafting an ad-hoc file. It enforces the 60–120 line budget, pairs `AGENTS.md` with a synced `CLAUDE.md`, captures `Core Invariants`, and harvests verified traps into a `## Known Pitfalls` table.

`seeed-embedded-mcp` automatically extracts both `> **Core Invariants:**` lines and `## Known Pitfalls` table rows from `AGENTS.md` into `get_guardrails`, so hardware caveats documented once in `AGENTS.md` serve both repository-local coding agents and federated MCP queries.

### 6. Register the repository for automatic indexing

- **Repos under `Seeed-Projects`, `Seeed-Studio`, or `Seeed-Solution`**: add the GitHub topic `seeed-embedded-mcp`:

```bash
gh repo edit <owner>/<repo> --add-topic seeed-embedded-mcp
```

- **Personal or external repos**: add one entry to `repos` in `seeed-embedded-mcp/registry/sources.json` specifying `repo`, `branch`, `role`, `products`, `frameworks`, and `exampleRoots`.

The daily GitHub Actions workflow (`sync-index.yml`) discovers tagged repositories and refreshes `data/index.json` automatically.

## Opt-In Hardware Debug Loop

By default, `seeed-embedded-mcp` runs in read-only knowledge mode (5 tools). Pass `--enable-debug` (or set `SEEED_MCP_ENABLE_DEBUG=1`) and optionally `--workspace-root <dir>` to enable 5 additional local debug-loop tools (10 tools total): `inspect_hardware`, `preflight_check`, `build_firmware`, `flash_and_monitor`, and `diagnose_failure`.

### Recommended firmware serial heartbeat

To make automated boot verification reliable, print concise single-line markers over the primary debug UART:
- `[SEEED_DIAG] key=value ...` for initialization diagnostics (for example, I2C bus scans, PSRAM size checks, or display controller IDs)
- `[BOOT_OK]` once core hardware initialization completes

### Pitfall feedback loop

After resolving a repeatable hardware, pin, or toolchain failure, take the `suggestedPitfallRow` returned by `diagnose_failure` and fold it into the repository's `AGENTS.md` `## Known Pitfalls` table via `write-agents-md`. Subsequent local agents and federated `get_guardrails` queries immediately benefit from the verified fix.
