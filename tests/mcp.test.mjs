import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function parseToolJson(result) {
  assert.ok(!result.isError, `Unexpected tool error: ${result.content?.[0]?.text}`);
  return JSON.parse(result.content[0].text);
}

test('seeed-embedded-mcp stdio integration suite', async (t) => {
  const transport = new StdioClientTransport({
    command: 'node',
    args: [path.join(ROOT_DIR, 'src', 'index.mjs')],
    cwd: ROOT_DIR,
    stderr: 'pipe',
  });

  const client = new Client({
    name: 'seeed-embedded-mcp-test-client',
    version: '0.1.0',
  });

  await client.connect(transport);
  t.after(async () => {
    await client.close();
  });

  await t.test('lists all 5 MCP tools', async () => {
    const res = await client.listTools();
    const names = res.tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, [
      'fetch_file',
      'get_guardrails',
      'get_repo_overview',
      'search_demos',
      'search_docs',
    ]);
  });

  await t.test('search_docs returns SenseCAP Indicator SCD41 doc', async () => {
    const data = parseToolJson(
      await client.callTool({
        name: 'search_docs',
        arguments: { query: 'SenseCAP Indicator SCD41', productLine: 'displays', limit: 5 },
      }),
    );
    assert.ok(data.results.length > 0);
    assert.ok(
      data.results.some((r) => r.summary.includes('SCD41') || r.title.toLowerCase().includes('co2')),
    );
    assert.ok(data.results[0].mdUrl.endsWith('.md'));
  });

  await t.test('get_guardrails returns reTerminal E1001 guardrails', async () => {
    const data = parseToolJson(
      await client.callTool({
        name: 'get_guardrails',
        arguments: { query: 'reTerminal E1001', productLine: 'displays' },
      }),
    );
    assert.ok(data.wikiGuardrails.length > 0);
    assert.ok(
      data.wikiGuardrails.some(
        (g) => g.text.includes('Seeed_GxEPD2') && g.text.includes('OPI PSRAM'),
      ),
    );
  });

  await t.test('search_demos finds sticky, zephyr, and esphome demos', async () => {
    const sticky = parseToolJson(
      await client.callTool({
        name: 'search_demos',
        arguments: { query: 'sticky', limit: 5 },
      }),
    );
    assert.ok(sticky.results.some((r) => r.repo === 'Seeed-Projects/OSHW-reTerminal-Sticky'));

    const zephyr = parseToolJson(
      await client.callTool({
        name: 'search_demos',
        arguments: { query: 'blinky', framework: 'zephyr', repo: 'Seeed-Zephyr-Project', limit: 5 },
      }),
    );
    assert.ok(zephyr.results.some((r) => r.repo === 'limengdu/Seeed-Zephyr-Project'));

    const esphome = parseToolJson(
      await client.callTool({
        name: 'search_demos',
        arguments: { framework: 'esphome', repo: 'xiao-esphome-projects', limit: 5 },
      }),
    );
    assert.ok(esphome.results.length > 0);
  });

  await t.test('get_repo_overview returns AGENTS.md and skills for OSHW-reTerminal-Sticky', async () => {
    const data = parseToolJson(
      await client.callTool({
        name: 'get_repo_overview',
        arguments: { repo: 'Seeed-Projects/OSHW-reTerminal-Sticky' },
      }),
    );
    assert.equal(data.agentsFile, 'AGENTS.md');
    assert.ok(data.skills.some((s) => s.name === 'sticky-idf-development'));
    assert.ok(data.sampleDemos.length > 0);
  });

  await t.test('fetch_file reads allowlisted Wiki .md and registered GitHub AGENTS.md', async () => {
    const wikiUrl =
      'https://wiki.seeedstudio.com/Sensor/SenseCAP/SenseCAP_Indicator/Get_started_with_SenseCAP_Indicator.md';
    const localWikiFile = path.resolve(
      ROOT_DIR,
      '..',
      'wiki-documents',
      'build',
      'Sensor',
      'SenseCAP',
      'SenseCAP_Indicator',
      'Get_started_with_SenseCAP_Indicator.md',
    );
    const wikiResult = await client.callTool({
      name: 'fetch_file',
      arguments: {
        url: wikiUrl,
        maxChars: 1500,
      },
    });
    if (fs.existsSync(localWikiFile)) {
      const wikiFile = parseToolJson(wikiResult);
      assert.equal(wikiFile.source, 'local-wiki-build');
      assert.ok(wikiFile.content.includes('SenseCAP Indicator'));
    } else if (!wikiResult.isError) {
      const wikiFile = parseToolJson(wikiResult);
      assert.equal(wikiFile.source, 'remote-wiki');
      assert.ok(wikiFile.content.includes('SenseCAP Indicator'));
    } else {
      assert.match(String(wikiResult.content?.[0]?.text || ''), /HTTP 404/);
    }

    const repoFile = parseToolJson(
      await client.callTool({
        name: 'fetch_file',
        arguments: {
          repo: 'Seeed-Projects/OSHW-reTerminal-Sticky',
          filePath: 'AGENTS.md',
          maxChars: 1500,
        },
      }),
    );
    assert.equal(repoFile.source, 'github-raw');
    assert.ok(repoFile.content.includes('reTerminal Sticky'));
  });

  await t.test('fetch_file rejects disallowed hosts, unregistered repos, and traversal', async () => {
    const badHost = await client.callTool({
      name: 'fetch_file',
      arguments: { url: 'https://example.com/llms.txt' },
    });
    assert.equal(badHost.isError, true);

    const badRepo = await client.callTool({
      name: 'fetch_file',
      arguments: { repo: 'unknown/repo', filePath: 'README.md' },
    });
    assert.equal(badRepo.isError, true);

    const traversal = await client.callTool({
      name: 'fetch_file',
      arguments: { repo: 'Seeed-Projects/OSHW-reTerminal-Sticky', filePath: '../secrets.txt' },
    });
    assert.equal(traversal.isError, true);
  });
});
