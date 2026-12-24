#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { loadStore } from './store.mjs';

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
        limit: z.number().int().min(1).max(30).optional().describe('Maximum results to return (default 10).'),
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
        limit: z.number().int().min(1).max(40).optional().describe('Maximum results to return (default 12).'),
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

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[mcp] seeed-embedded-mcp ready (${store.index?.stats?.wikiDocs || 0} docs, ${store.index?.stats?.reposIndexed || 0} repos, ${store.index?.stats?.demosDiscovered || 0} demos)`,
  );
}

main().catch((err) => {
  console.error(`[mcp] Fatal error: ${err.message}`);
  process.exit(1);
});
