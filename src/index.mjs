#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { loadStore } from './store.mjs';
import { createDebugTools } from './debug.mjs';

function getFlagValue(argv, flag) {
  const inline = argv.find((arg) => arg.startsWith(`${flag}=`));
  if (inline) return inline.slice(flag.length + 1);
  const idx = argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1];
  return null;
}

function textResponse(payload) {
  return {
    content: [
      {
        type: 'text',
        text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function errorResponse(err) {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: err instanceof Error ? err.message : String(err),
      },
    ],
  };
}

async function main() {
  const store = loadStore();
  const debugModeEnabled =
    process.argv.includes('--enable-debug') ||
    /^(1|true|yes)$/i.test(process.env.SEEED_MCP_ENABLE_DEBUG || '');
  const workspaceRoot =
    getFlagValue(process.argv, '--workspace-root') || process.env.SEEED_MCP_WORKSPACE_ROOT || null;
  const toolsCount = debugModeEnabled ? 10 : 5;

  if (process.argv.includes('--check')) {
    const status = {
      name: 'seeed-embedded-mcp',
      wikiBaseUrl: store.sources.wiki?.baseUrl || null,
      wikiSubIndexesConfigured: Array.isArray(store.sources.wiki?.subIndexes)
        ? store.sources.wiki.subIndexes.length
        : 0,
      registeredRepos: Array.isArray(store.sources.repos) ? store.sources.repos.length : 0,
      indexFilePresent: Boolean(store.index),
      indexPath: 'data/index.json',
      wikiDocs: store.index?.stats?.wikiDocs || 0,
      wikiGuardrails: store.index?.stats?.wikiGuardrails || 0,
      reposIndexed: store.index?.stats?.reposIndexed || 0,
      demosDiscovered: store.index?.stats?.demosDiscovered || 0,
      skillsDiscovered: store.index?.stats?.skillsDiscovered || 0,
      debugModeEnabled,
      workspaceRoot,
      toolsCount,
    };
    console.log(JSON.stringify(status, null, 2));
    return;
  }

  const server = new McpServer({
    name: 'seeed-embedded-mcp',
    version: '0.1.0',
  });

  server.registerTool(
    'search_docs',
    {
      title: 'Search Seeed Embedded Wiki Docs',
      description:
        'Search indexed Seeed Studio Wiki English docs across XIAO, Grove, ePaper/reTerminal E, LCD/reTerminal D, SenseCAP Indicator, Wio Terminal, Seeeduino, mmWave Radar, and IoT Button. Returns ranked static .md URLs and summaries; follow up with fetch_file to read full page text.',
      inputSchema: {
        query: z.string().min(1).describe('Hardware name, chip, sensor, protocol, or topic keywords.'),
        productLine: z
          .enum(['xiao', 'grove', 'displays', 'mcu-sensors'])
          .optional()
          .describe('Optional product-line filter matching llms-*.txt sub-indexes.'),
        limit: z.number().int().min(1).max(20).optional().describe('Maximum results to return (default 5).'),
      },
    },
    async (args) => {
      try {
        return textResponse(store.searchDocs(args));
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  server.registerTool(
    'get_guardrails',
    {
      title: 'Get Hardware Guardrails & Repo Instructions',
      description:
        'Retrieve hardware safety rules, pin/voltage constraints, required custom libraries, and AGENTS.md/CLAUDE.md guidance before generating wiring or firmware code.',
      inputSchema: {
        query: z.string().optional().describe('Board, chip, or peripheral keywords (for example, "reTerminal E1001" or "Sticky").'),
        productLine: z
          .enum(['xiao', 'grove', 'displays', 'mcu-sensors'])
          .optional()
          .describe('Optional Wiki product-line filter.'),
      },
    },
    async (args) => {
      try {
        return textResponse(store.getGuardrails(args));
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  server.registerTool(
    'search_demos',
    {
      title: 'Search Federated Demo Repositories',
      description:
        'Search example projects and firmware demos discovered across all 13 registered Seeed GitHub repositories. Returns entryDir, inferred frameworks, keyFiles, and GitHub URLs; follow up with fetch_file to inspect source or build files.',
      inputSchema: {
        query: z.string().optional().describe('Feature, board, protocol, or folder keywords (for example, "sticky", "zephyr", "esphome").'),
        product: z.string().optional().describe('Optional target product filter (for example, "reterminal-e1001", "xiao-esp32c5").'),
        framework: z
          .enum(['arduino', 'esp-idf', 'esphome', 'platformio', 'micropython', 'circuitpython', 'zephyr', 'other'])
          .optional()
          .describe('Optional firmware framework filter.'),
        repo: z.string().optional().describe('Optional owner/repo substring filter.'),
        limit: z.number().int().min(1).max(20).optional().describe('Maximum results to return (default 5).'),
      },
    },
    async (args) => {
      try {
        return textResponse(store.searchDemos(args));
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  server.registerTool(
    'get_repo_overview',
    {
      title: 'Get Repository Overview',
      description:
        'List all registered repositories (when `repo` is omitted) or inspect one repository in detail, including README excerpt, AGENTS.md/CLAUDE.md excerpt, bundled SKILL.md paths, metadata files, and sample demos.',
      inputSchema: {
        repo: z.string().optional().describe('Repository full name (for example, "Seeed-Projects/OSHW-reTerminal-Sticky") or short name.'),
      },
    },
    async (args) => {
      try {
        return textResponse(store.getRepoOverview(args));
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  server.registerTool(
    'fetch_file',
    {
      title: 'Fetch Allowlisted Wiki or Repo File',
      description:
        'Fetch full text (truncated to maxChars) of either an allowlisted Wiki .md / llms*.txt URL or a relative file inside one of the registered GitHub repositories. Rejects external hosts, unregistered repos, and path traversal.',
      inputSchema: {
        url: z.string().optional().describe('Allowlisted https://wiki.seeedstudio.com/...md or /llms*.txt URL.'),
        repo: z.string().optional().describe('Registered repository full name (required with filePath when url is omitted).'),
        filePath: z.string().optional().describe('Relative file path inside the registered repository.'),
        maxChars: z.number().int().min(500).max(40000).optional().describe('Character limit for returned text (default 12000).'),
      },
    },
    async (args) => {
      try {
        return textResponse(await store.fetchFile(args));
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  if (debugModeEnabled) {
    const debugTools = createDebugTools(store, { workspaceRoot });

    server.registerTool(
      'inspect_hardware',
      {
        title: 'Inspect Connected Hardware and Toolchains',
        description:
          'Detect connected USB serial ports/boards, installed embedded CLI toolchains (arduino-cli, idf.py, pio, esphome, esptool, pyserial), and local project metadata. Requires --enable-debug.',
        inputSchema: {
          projectDir: z.string().optional().describe('Optional local project directory to inspect.'),
        },
      },
      async (args) => {
        try {
          return textResponse(await debugTools.inspectHardware(args));
        } catch (err) {
          return errorResponse(err);
        }
      },
    );

    server.registerTool(
      'preflight_check',
      {
        title: 'Run Hardware Preflight Check',
        description:
          'Scan local firmware sources and build configuration against built-in Seeed product guardrails and manifest debug.preflightChecks before compiling or flashing. Requires --enable-debug.',
        inputSchema: {
          projectDir: z.string().describe('Local project directory path.'),
          entryDir: z.string().optional().describe('Optional relative entry directory inside projectDir.'),
          product: z.string().optional().describe('Optional product ID override (for example, "reterminal-e1001").'),
          framework: z.string().optional().describe('Optional framework override.'),
          buildCommand: z.string().optional().describe('Optional build command to inspect for required flags.'),
          fqbn: z.string().optional().describe('Optional Arduino FQBN to inspect for required options.'),
        },
      },
      async (args) => {
        try {
          return textResponse(await debugTools.preflightCheck(args));
        } catch (err) {
          return errorResponse(err);
        }
      },
    );

    server.registerTool(
      'build_firmware',
      {
        title: 'Build Firmware Non-Interactively',
        description:
          'Run the firmware build command in entryDir with a hard timeout and return structured compiler errors, warnings, and memory usage. Requires --enable-debug.',
        inputSchema: {
          projectDir: z.string().describe('Local project directory path.'),
          entryDir: z.string().optional().describe('Optional relative entry directory inside projectDir.'),
          framework: z
            .enum(['arduino', 'esp-idf', 'esphome', 'platformio', 'micropython', 'circuitpython', 'zephyr', 'other'])
            .optional()
            .describe('Optional framework override.'),
          buildCommand: z.string().optional().describe('Explicit build command override.'),
          fqbn: z.string().optional().describe('Arduino FQBN when building an Arduino sketch.'),
          timeoutSec: z.number().int().min(5).max(600).optional().describe('Timeout in seconds (default 180).'),
        },
      },
      async (args) => {
        try {
          return textResponse(await debugTools.buildFirmware(args));
        } catch (err) {
          return errorResponse(err);
        }
      },
    );

    server.registerTool(
      'flash_and_monitor',
      {
        title: 'Flash Firmware and Capture Bounded Serial Log',
        description:
          'Optionally flash firmware to a serial port, capture bounded serial output via pyserial (never hangs), extract [SEEED_DIAG] fields, detect panics/crash loops, and stop early on readyPattern. Requires --enable-debug.',
        inputSchema: {
          projectDir: z.string().describe('Local project directory path.'),
          entryDir: z.string().optional().describe('Optional relative entry directory inside projectDir.'),
          framework: z
            .enum(['arduino', 'esp-idf', 'esphome', 'platformio', 'micropython', 'circuitpython', 'zephyr', 'other'])
            .optional()
            .describe('Optional framework override.'),
          flash: z.boolean().optional().describe('Set false to monitor without flashing (default true).'),
          flashCommand: z.string().optional().describe('Explicit flash command override ({port} placeholder supported).'),
          port: z.string().optional().describe('Target serial port (auto-selected only when a single port is attached).'),
          fqbn: z.string().optional().describe('Arduino FQBN for upload.'),
          baud: z.number().int().min(300).max(4000000).optional().describe('Serial baud rate (default 115200 or manifest debug.serialBaud).'),
          monitorSeconds: z.number().int().min(1).max(60).optional().describe('Max seconds to capture serial output (default 10).'),
          readyPattern: z.string().optional().describe('Regex signaling healthy boot (default "\\\\[BOOT_OK\\\\]").'),
          expectPattern: z.string().optional().describe('Optional extra regex to exit early on match.'),
          pulseReset: z.boolean().optional().describe('Toggle RTS/DTR reset before monitoring (default false).'),
          eraseFlash: z.boolean().optional().describe('Allow commands containing erase-flash (default false).'),
          timeoutSec: z.number().int().min(5).max(600).optional().describe('Flash command timeout in seconds (default 180).'),
        },
      },
      async (args) => {
        try {
          return textResponse(await debugTools.flashAndMonitor(args));
        } catch (err) {
          return errorResponse(err);
        }
      },
    );

    server.registerTool(
      'diagnose_failure',
      {
        title: 'Diagnose Build or Serial Failure',
        description:
          'Analyze compiler errors or serial logs against crash signatures, Wiki guardrails, and local AGENTS.md Known Pitfalls, returning recommended fixes and a draft Known Pitfalls table row. Requires --enable-debug.',
        inputSchema: {
          log: z.string().optional().describe('Captured serial log text.'),
          errorText: z.string().optional().describe('Compiler or flash error text.'),
          projectDir: z.string().optional().describe('Optional local project directory to read AGENTS.md Known Pitfalls.'),
          product: z.string().optional().describe('Optional product ID for guardrail lookup.'),
          framework: z.string().optional().describe('Optional framework name.'),
        },
      },
      async (args) => {
        try {
          return textResponse(await debugTools.diagnoseFailure(args));
        } catch (err) {
          return errorResponse(err);
        }
      },
    );
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[mcp] seeed-embedded-mcp ready (${store.index?.stats?.wikiDocs || 0} docs, ${store.index?.stats?.reposIndexed || 0} repos, ${store.index?.stats?.demosDiscovered || 0} demos, mode=${debugModeEnabled ? 'debug' : 'read-only'} (${toolsCount} tools))`,
  );
}

main().catch((err) => {
  console.error(`[mcp] Fatal error: ${err.message}`);
  process.exit(1);
});
