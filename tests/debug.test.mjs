import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { validateManifestObject } from '../scripts/validate-manifest.mjs';
import {
  analyzeSerialLog,
  parseBuildDiagnostics,
  resolveSafeProjectDir,
  runPreflightCheck,
} from '../src/debug.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function parseToolJson(result) {
  assert.ok(!result.isError, `Unexpected tool error: ${result.content?.[0]?.text}`);
  return JSON.parse(result.content[0].text);
}

test('validateManifestObject accepts valid debug block and rejects invalid debug fields', () => {
  const base = {
    schemaVersion: '1.0',
    scope: 'single-project',
    id: 'reterminal-e1001-demo',
    title: 'reTerminal E1001 Demo',
    summary: 'Monochrome ePaper firmware with diagnostic boot heartbeat.',
    products: ['reterminal-e1001'],
    frameworks: ['arduino'],
  };

  assert.deepEqual(
    validateManifestObject({
      ...base,
      debug: {
        serialBaud: 115200,
        readyPattern: '\\[BOOT_OK\\]',
        bootTimeoutSec: 8,
        uartRole: 'ch340-serial1',
        enterBootloader: 'hold BOOT + tap RESET',
        preflightChecks: [
          { type: 'require_flag', value: 'PSRAM=opi', reason: 'E1001 requires OPI PSRAM' },
          { type: 'forbid_include', value: '<GxEPD2_BW.h>', reason: 'Use Seeed_GxEPD2' },
        ],
        simCommand: 'pytest tests/sim',
      },
    }),
    [],
  );

  const errs = validateManifestObject({
    ...base,
    debug: {
      serialBaud: 50,
      readyPattern: '[unclosed',
      bootTimeoutSec: 500,
      uartRole: 'invalid-role',
      extraDebugKey: true,
      preflightChecks: [
        { type: 'forbid_pattern', value: '[bad-regex', reason: 'bad regex', extra: 1 },
      ],
    },
  });
  assert.ok(errs.some((e) => e.includes('serialBaud')));
  assert.ok(errs.some((e) => e.includes('readyPattern')));
  assert.ok(errs.some((e) => e.includes('bootTimeoutSec')));
  assert.ok(errs.some((e) => e.includes('uartRole')));
  assert.ok(errs.some((e) => e.includes('Unknown debug property')));
  assert.ok(errs.some((e) => e.includes('Unknown debug.preflightChecks[0] property')));
  assert.ok(errs.some((e) => e.includes('is not a valid regex')));
});

test('runPreflightCheck catches hardware traps and enforces workspaceRoot boundaries', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seeed-preflight-test-'));
  try {
    // 1. reTerminal E1002 bad upstream GxEPD2 + missing OPI PSRAM
    const e1002Dir = path.join(tmpDir, 'e1002-bad');
    fs.mkdirSync(e1002Dir, { recursive: true });
    fs.writeFileSync(
      path.join(e1002Dir, 'demo.ino'),
      '#include <GxEPD2_BW.h>\nvoid setup() { Serial.begin(115200); }\n',
      'utf8',
    );
    const e1002Bad = runPreflightCheck({
      projectRoot: e1002Dir,
      product: 'reterminal-e1002',
      framework: 'arduino',
    });
    assert.equal(e1002Bad.ok, false);
    assert.ok(e1002Bad.blockers.some((b) => b.id === 'reterminal-e-no-upstream-gxepd2'));
    assert.ok(e1002Bad.warnings.some((w) => w.id === 'reterminal-e-opi-psram'));
    assert.ok(e1002Bad.warnings.some((w) => w.id === 'reterminal-e-serial1'));

    // 2. XIAO ESP32-S3 analogRead on A11
    const s3Dir = path.join(tmpDir, 's3-bad');
    fs.mkdirSync(s3Dir, { recursive: true });
    fs.writeFileSync(path.join(s3Dir, 'sketch.ino'), 'void loop() { int v = analogRead(A11); }\n', 'utf8');
    const s3Bad = runPreflightCheck({ projectRoot: s3Dir, product: 'xiao-esp32s3' });
    assert.equal(s3Bad.ok, false);
    assert.ok(s3Bad.blockers.some((b) => b.id === 'xiao-s3-no-adc-gpio41-42'));

    // 3. reTerminal D1001 root build with examples/ subdirectory
    const d1001Dir = path.join(tmpDir, 'd1001-root');
    fs.mkdirSync(path.join(d1001Dir, 'examples'), { recursive: true });
    const d1001Bad = runPreflightCheck({ projectRoot: d1001Dir, product: 'reterminal-d1001' });
    assert.equal(d1001Bad.ok, false);
    assert.ok(d1001Bad.blockers.some((b) => b.id === 'd1001-subdir-build'));

    // 4. Compliant project with custom manifest check passing
    const goodDir = path.join(tmpDir, 'e1001-good');
    fs.mkdirSync(goodDir, { recursive: true });
    fs.writeFileSync(
      path.join(goodDir, 'seeed-embedded.json'),
      JSON.stringify({
        schemaVersion: '1.0',
        id: 'e1001-good',
        title: 'E1001 Good',
        summary: 'Compliant E1001 sketch.',
        products: ['reterminal-e1001'],
        frameworks: ['arduino'],
        buildCommand: 'arduino-cli compile --fqbn esp32:esp32:XIAO_ESP32S3:PSRAM=opi .',
        debug: {
          preflightChecks: [
            { type: 'require_flag', value: 'PSRAM=opi', reason: 'OPI PSRAM required' },
            { type: 'forbid_include', value: '<GxEPD2_BW.h>', reason: 'Use Seeed_GxEPD2' },
          ],
        },
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(goodDir, 'good.ino'),
      '#include <Seeed_GFX.h>\nvoid setup() { Serial1.begin(115200, SERIAL_8N1, 44, 43); Serial1.println("[BOOT_OK]"); }\n',
      'utf8',
    );
    const good = runPreflightCheck({ projectRoot: goodDir });
    assert.equal(good.ok, true);
    assert.equal(good.blockers.length, 0);
    assert.equal(good.warnings.length, 0);

    // 5. Workspace root boundary enforcement
    assert.throws(() => resolveSafeProjectDir(os.tmpdir(), goodDir), /outside allowed workspaceRoot/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseBuildDiagnostics extracts GCC errors, warnings, and memory usage', () => {
  const sample = [
    'src/main.cpp:42:13: warning: unused variable x [-Wunused-variable]',
    'src/main.cpp:58:5: error: "POWER_LATCH_PIN" was not declared in this scope',
    'Sketch uses 312456 bytes (23%) of program storage space.',
    'Global variables use 21456 bytes (6%) of dynamic memory.',
  ].join('\n');

  const diag = parseBuildDiagnostics(sample);
  assert.equal(diag.errorCount, 1);
  assert.equal(diag.warningCount, 1);
  assert.equal(diag.errors[0].file, 'src/main.cpp');
  assert.equal(diag.errors[0].line, 58);
  assert.equal(diag.memoryUsage.length, 2);
});

test('analyzeSerialLog classifies healthy, panic, crash_loop, driver conflict, and no_output', () => {
  const healthy = analyzeSerialLog(
    [
      '[SEEED_DIAG] board=reterminal-e1001 fw=1.0.0',
      '[SEEED_DIAG] bus=i2c0 found=0x51,0x5D',
      '[BOOT_OK]',
    ].join('\n'),
  );
  assert.equal(healthy.status, 'healthy');
  assert.equal(healthy.matchedReady, true);
  assert.equal(healthy.diagFields.board, 'reterminal-e1001');
  assert.equal(healthy.diagFields.found, '0x51,0x5D');

  const panic = analyzeSerialLog(
    [
      'Guru Meditation Error: Core  1 panic\'ed (LoadProhibited). Exception was unhandled.',
      'Backtrace: 0x400d1234:0x3ffb1230 0x400d5678:0x3ffb1250',
    ].join('\n'),
  );
  assert.equal(panic.status, 'panic');
  assert.ok(panic.backtrace.length >= 1);

  const crashLoop = analyzeSerialLog(
    [
      'rst:0x1 (POWERON_RESET),boot:0x13 (SPI_FAST_FLASH_BOOT)',
      'rst:0xc (SW_CPU_RESET),boot:0x13 (SPI_FAST_FLASH_BOOT)',
    ].join('\n'),
  );
  assert.equal(crashLoop.status, 'crash_loop');
  assert.equal(crashLoop.resetCount, 2);

  const i2cConflict = analyzeSerialLog('E (100) i2c: CONFLICT! driver_ng is not allowed to be used with legacy driver');
  assert.equal(i2cConflict.status, 'runtime_error');
  assert.ok(i2cConflict.issues.some((i) => i.id === 'idf-i2c-driver-conflict'));

  const empty = analyzeSerialLog('   \n  ');
  assert.equal(empty.status, 'no_output');
});

test('stdio MCP server is read-only (5 tools) by default and exposes 10 tools with --enable-debug', async () => {
  const defaultTransport = new StdioClientTransport({
    command: 'node',
    args: [path.join(ROOT_DIR, 'src', 'index.mjs')],
    cwd: ROOT_DIR,
    stderr: 'pipe',
  });
  const defaultClient = new Client({ name: 'seeed-debug-default-test', version: '0.1.0' });
  await defaultClient.connect(defaultTransport);
  try {
    const listed = await defaultClient.listTools();
    assert.equal(listed.tools.length, 5);
    assert.ok(!listed.tools.some((t) => t.name === 'flash_and_monitor'));
  } finally {
    await defaultClient.close();
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seeed-mcp-debug-ws-'));
  const projDir = path.join(tmpDir, 'sticky-demo');
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(
    path.join(projDir, 'AGENTS.md'),
    [
      '# AGENTS.md',
      '',
      '## Known Pitfalls',
      '| Symptom | Root cause | Correct practice |',
      '| --- | --- | --- |',
      '| Device powers off after unplugging USB | Power latch pin stays LOW | Assert the power latch pin in app_main |',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(projDir, 'main.ino'),
    '#include <Seeed_GFX.h>\nvoid setup() { Serial1.begin(115200); }\n',
    'utf8',
  );

  const debugTransport = new StdioClientTransport({
    command: 'node',
    args: [path.join(ROOT_DIR, 'src', 'index.mjs'), '--enable-debug', '--workspace-root', tmpDir],
    cwd: ROOT_DIR,
    stderr: 'pipe',
  });
  const debugClient = new Client({ name: 'seeed-debug-enabled-test', version: '0.1.0' });
  await debugClient.connect(debugTransport);
  try {
    const listed = await debugClient.listTools();
    assert.equal(listed.tools.length, 10);
    const names = listed.tools.map((t) => t.name);
    for (const expected of ['inspect_hardware', 'preflight_check', 'build_firmware', 'flash_and_monitor', 'diagnose_failure']) {
      assert.ok(names.includes(expected), `Missing debug tool: ${expected}`);
    }

    const hw = parseToolJson(
      await debugClient.callTool({ name: 'inspect_hardware', arguments: { projectDir: projDir } }),
    );
    assert.equal(hw.project.hasAgentsMd, true);
    assert.ok(hw.toolchains.python3.available);

    const pre = parseToolJson(
      await debugClient.callTool({ name: 'preflight_check', arguments: { projectDir: projDir, product: 'reterminal-e1001' } }),
    );
    assert.equal(pre.ok, true);

    const diag = parseToolJson(
      await debugClient.callTool({
        name: 'diagnose_failure',
        arguments: {
          projectDir: projDir,
          product: 'reterminal-sticky',
          log: 'Brownout detector was triggered after unplugging USB',
        },
      }),
    );
    assert.equal(diag.status, 'brownout');
    assert.ok(diag.matchedPitfalls.length >= 1);
    assert.ok(typeof diag.suggestedPitfallRow === 'string' && diag.suggestedPitfallRow.startsWith('| '));

    const escaped = await debugClient.callTool({
      name: 'preflight_check',
      arguments: { projectDir: ROOT_DIR },
    });
    assert.equal(escaped.isError, true);
  } finally {
    await debugClient.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
