import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateManifestObject } from '../scripts/validate-manifest.mjs';
import { extractGuardrailsFromMarkdown, narrowProductsByPath } from '../scripts/sync.mjs';
import { loadStore } from '../src/store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VALIDATOR_PATH = path.resolve(__dirname, '..', 'scripts', 'validate-manifest.mjs');

const VALID_MANIFEST = {
  schemaVersion: '1.0',
  scope: 'single-project',
  id: 'reterminal-e1001-weather-dashboard',
  title: 'reTerminal E1001 Weather Dashboard',
  summary: 'Monochrome ePaper weather station powered by ESP32-S3.',
  products: ['reterminal-e1001'],
  frameworks: ['arduino'],
  entryDir: 'examples/weather_dashboard',
  buildCommand: 'arduino-cli compile --fqbn esp32:esp32:XIAO_ESP32S3:PSRAM=opi .',
  wikiUrl: 'https://wiki.seeedstudio.com/getting_started_with_reterminal_e1001/',
  guardrails: ['Enable OPI PSRAM when compiling for reTerminal E1001.'],
  keyFiles: ['README.md', 'examples/weather_dashboard/weather_dashboard.ino'],
  tags: ['epaper', 'weather'],
};

test('validateManifestObject accepts valid manifest and rejects invalid fields', () => {
  assert.deepEqual(validateManifestObject(VALID_MANIFEST), []);

  const missingErrors = validateManifestObject({ schemaVersion: '1.0' });
  assert.ok(missingErrors.some((e) => e.includes('"id"')));
  assert.ok(missingErrors.some((e) => e.includes('"products"')));

  const invalidFields = validateManifestObject({
    ...VALID_MANIFEST,
    scope: 'multi',
    extraField: true,
    products: ['ReTerminal_E1001'],
    frameworks: ['unknown-fw'],
    wikiUrl: 'ftp://example.com/page',
    keyFiles: ['../secrets.txt'],
  });
  assert.ok(invalidFields.some((e) => e.includes('scope must be')));
  assert.ok(invalidFields.some((e) => e.includes('Unknown property "extraField"')));
  assert.ok(invalidFields.some((e) => e.includes('Invalid product ID')));
  assert.ok(invalidFields.some((e) => e.includes('Unsupported framework')));
  assert.ok(invalidFields.some((e) => e.includes('wikiUrl')));
  assert.ok(invalidFields.some((e) => e.includes('keyFiles')));
});

test('validate-manifest CLI exits 0 on valid manifest file and non-zero on invalid file', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seeed-manifest-test-'));
  try {
    const validPath = path.join(tmpDir, 'valid.json');
    fs.writeFileSync(validPath, JSON.stringify(VALID_MANIFEST, null, 2), 'utf8');
    const out = execFileSync('node', [VALIDATOR_PATH, validPath], { encoding: 'utf8' });
    const parsed = JSON.parse(out);
    assert.equal(parsed.valid, true);
    assert.equal(parsed.id, VALID_MANIFEST.id);

    const invalidPath = path.join(tmpDir, 'invalid.json');
    fs.writeFileSync(invalidPath, JSON.stringify({ id: 'BadSlug' }), 'utf8');
    assert.throws(() => execFileSync('node', [VALIDATOR_PATH, invalidPath], { stdio: 'pipe' }));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('fetchFile allows topic-discovered repositories present only in data/index.json', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seeed-allowlist-test-'));
  try {
    const sourcesPath = path.join(tmpDir, 'sources.json');
    const indexPath = path.join(tmpDir, 'index.json');

    fs.writeFileSync(
      sourcesPath,
      JSON.stringify({
        schemaVersion: '1.0',
        wiki: { baseUrl: 'https://wiki.seeedstudio.com', rootIndex: 'llms.txt', subIndexes: [] },
        discovery: { githubOrgs: ['Seeed-Projects'], topic: 'seeed-embedded-mcp' },
        repos: [],
      }),
      'utf8',
    );
    fs.writeFileSync(
      indexPath,
      JSON.stringify({
        schemaVersion: '1.0',
        wiki: { baseUrl: 'https://wiki.seeedstudio.com', subIndexes: [], guardrails: {}, docs: [] },
        repos: [
          {
            repo: 'Seeed-Projects/OSHW-reTerminal-Sticky',
            branch: 'main',
            role: 'discovered-repo',
            products: ['reterminal-sticky'],
            frameworks: ['esp-idf'],
          },
        ],
        demos: [],
      }),
      'utf8',
    );

    const store = loadStore({ sourcesPath, indexPath });
    const result = await store.fetchFile({
      repo: 'Seeed-Projects/OSHW-reTerminal-Sticky',
      filePath: 'AGENTS.md',
      maxChars: 600,
    });
    assert.equal(result.source, 'github-raw');
    assert.equal(result.repo, 'Seeed-Projects/OSHW-reTerminal-Sticky');
    assert.ok(result.content.includes('reTerminal Sticky'));

    await assert.rejects(
      () => store.fetchFile({ repo: 'unknown/repo', filePath: 'README.md' }),
      /not allowlisted/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('extractGuardrailsFromMarkdown parses write-agents-md Core Invariants and Known Pitfalls table', () => {
  const agentsMd = [
    '# AGENTS.md',
    '',
    '> **Project:** Firmware for reTerminal E1001.',
    '> **Core Invariants:** ESP32-S3 with 8 MB OPI PSRAM, Seeed_GxEPD2 required.',
    '',
    '## Known Pitfalls',
    '| Symptom | Root cause | Correct practice |',
    '| --- | --- | --- |',
    '| Blank screen after flash | Upstream GxEPD2 misses panel init | Use Seeed_GxEPD2 or Seeed_GFX ID 520 |',
    '| Missing serial logs | CH340 connects to UART1 | Use Serial1 on GPIO44/GPIO43 at 115200 |',
  ].join('\n');

  const extracted = extractGuardrailsFromMarkdown(agentsMd);
  assert.ok(extracted.some((item) => item.includes('Core Invariants: ESP32-S3 with 8 MB OPI PSRAM')));
  assert.ok(extracted.some((item) => item.includes('Blank screen after flash') && item.includes('Seeed_GxEPD2')));
  assert.ok(extracted.some((item) => item.includes('Missing serial logs') && item.includes('Serial1')));
});

test('narrowProductsByPath narrows multi-product collection paths to exact product IDs', () => {
  assert.deepEqual(
    narrowProductsByPath('examples/base/E1001_ChineseTextDemo', [
      'reterminal-e1001',
      'reterminal-e1002',
      'reterminal-d1001',
    ]),
    ['reterminal-e1001'],
  );
  assert.deepEqual(
    narrowProductsByPath('examples/common/shared_helper', ['reterminal-e1001', 'reterminal-d1001']),
    ['reterminal-e1001', 'reterminal-d1001'],
  );
});
