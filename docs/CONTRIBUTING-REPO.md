# Contributing a Repository

`seeed-embedded-mcp` keeps product and project source code in each repository and builds a unified searchable index from lightweight metadata.

## 1. Eligibility

Onboard repositories that contain complete, reproducible firmware or code intended for external developers or recurring customer scenarios. Skip scratch experiments, work-in-progress dumps, and pure schematic or document backups.

## 2. Add `seeed-embedded.json` at your repository root

Create a `seeed-embedded.json` file that conforms to `schema/seeed-embedded.schema.json`. Set `"scope": "single-project"` for a repository focused on one product or firmware so it is indexed as a single clean entry, and list the most specific lowercase kebab-case product IDs in `products`:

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
  "tags": ["epaper", "weather", "wifi"]
}
```

Use `"scope": "collection"` only for multi-example repositories.

### Optional `debug` section (for hardware Debug Loop)

Repositories supporting automated preflight checks, builds, flashing, and serial verification can include an optional `debug` object in `seeed-embedded.json`:

```json
"debug": {
  "serialBaud": 115200,
  "readyPattern": "\\[BOOT_OK\\]",
  "bootTimeoutSec": 8,
  "uartRole": "ch340-serial1",
  "enterBootloader": "hold BOOT + tap RESET",
  "preflightChecks": [
    {
      "type": "require_flag",
      "value": "PSRAM=opi",
      "reason": "reTerminal E1001 requires OPI PSRAM."
    },
    {
      "type": "forbid_include",
      "value": "<GxEPD2_BW.h>",
      "reason": "Use Seeed_GxEPD2 or Seeed_GFX instead of upstream GxEPD2."
    }
  ]
}
```

Example firmware can print `[SEEED_DIAG]` key-value lines followed by `[BOOT_OK]` on boot so `flash_and_monitor` exits early with structured hardware status.

## 3. Validate your manifest

```bash
npm run validate-manifest -- /path/to/your-repo/seeed-embedded.json
```

## 4. Keep `AGENTS.md` concise

If you maintain `AGENTS.md` (with the `write-agents-md` skill), `seeed-embedded-mcp` automatically harvests `> **Core Invariants:**` lines and `## Known Pitfalls` table rows into `get_guardrails`. Document hardware traps once in `AGENTS.md` so both repository-local AI agents and federated MCP queries use the same source of truth.

## 5. Register for discovery

Choose either option:

- **Automatic discovery**: add the GitHub topic `seeed-embedded-mcp` to your repository under `Seeed-Projects`, `Seeed-Studio`, or `Seeed-Solution`:

```bash
gh repo edit <owner>/<repo> --add-topic seeed-embedded-mcp
```

- **Explicit registration**: add your repository entry to `registry/sources.json` in this repository.

## 6. Automated sync

`.github/workflows/sync-index.yml` runs daily at 02:00 UTC (and on manual dispatch or registry updates), discovers repositories carrying the `seeed-embedded-mcp` topic, refreshes `data/index.json` when content changes, and runs `npm test` before committing.
