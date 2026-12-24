# Contributing a Demo Repository

`seeed-embedded-mcp` keeps demo source code in each product's own GitHub repository and builds a unified searchable index from lightweight metadata.

## 1. Add `seeed-demo.json` at your repository root

Create a `seeed-demo.json` file that conforms to `schema/seeed-demo.schema.json`:

```json
{
  "schemaVersion": "1.0",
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

## 2. Register for discovery

Choose either option:

- **Automatic discovery**: add the GitHub topic `seeed-embedded-demo` to your repository (under `Seeed-Projects`, `Seeed-Studio`, or `Seeed-Solution`).
- **Explicit registration**: add your repository entry to `registry/sources.json` in this repository.

## 3. Keep code and metadata together

Update `seeed-demo.json` inside the same repository whenever entry directories, board options, or build commands change. The scheduled sync pipeline picks up updates automatically.
