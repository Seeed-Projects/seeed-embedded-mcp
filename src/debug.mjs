import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_READY_PATTERN,
  LOG_SIGNATURES,
  PRODUCT_PREFLIGHT_RULES,
  USB_DEVICE_PROFILES,
} from './hardware-profiles.mjs';

const MAX_SCAN_FILES = 120;
const MAX_FILE_BYTES = 200 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024;
const DEFAULT_BUILD_TIMEOUT_SEC = 180;
const MAX_BUILD_TIMEOUT_SEC = 600;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'build', '.pio', '.esphome', '.cache', '.trash', 'dist', 'managed_components']);
const SOURCE_EXTS = new Set(['.ino', '.c', '.cc', '.cpp', '.h', '.hpp', '.py', '.yaml', '.yml', '.ini', '.conf', '.defaults', '.cmake']);
const CONFIG_FILENAMES = new Set(['CMakeLists.txt', 'platformio.ini', 'prj.conf', 'sdkconfig', 'sdkconfig.defaults']);
const DANGEROUS_CMD_RE = /(?:^|[;&|]\s*)(?:sudo|rm\s+-[a-z]*[rf]|mkfs|dd\s+if=|shutdown|reboot|chmod\s+-R)\b/i;
const ERASE_FLASH_RE = /\berase[-_]flash\b/i;

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.floor(n), min), max);
}

function isWithinDir(candidate, root) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function resolveSafeProjectDir(projectDir, workspaceRoot = null) {
  const target = path.resolve(projectDir || process.cwd());
  if (!fs.existsSync(target)) {
    throw new Error(`Project directory does not exist: ${target}`);
  }
  const realTarget = fs.realpathSync(target);
  if (!fs.statSync(realTarget).isDirectory()) {
    throw new Error(`Project path is not a directory: ${target}`);
  }
  if (workspaceRoot) {
    const rootResolved = path.resolve(workspaceRoot);
    if (!fs.existsSync(rootResolved)) {
      throw new Error(`Configured workspace root does not exist: ${rootResolved}`);
    }
    const realRoot = fs.realpathSync(rootResolved);
    if (!isWithinDir(realTarget, realRoot)) {
      throw new Error(`Project directory is outside allowed workspaceRoot (${realRoot}): ${realTarget}`);
    }
  }
  return realTarget;
}

export function resolveSafeEntryDir(projectRoot, entryDir) {
  const clean = String(entryDir || '.').replace(/\\/g, '/').trim() || '.';
  if (clean.startsWith('/') || clean.includes('\0') || clean.split('/').some((s) => s === '..')) {
    throw new Error(`Invalid relative entryDir: ${entryDir}`);
  }
  const realRoot = fs.realpathSync(projectRoot);
  const candidate = path.resolve(realRoot, clean);
  if (!fs.existsSync(candidate)) {
    throw new Error(`Entry directory does not exist: ${clean}`);
  }
  const realCandidate = fs.realpathSync(candidate);
  if (!isWithinDir(realCandidate, realRoot) || !fs.statSync(realCandidate).isDirectory()) {
    throw new Error(`Entry directory escapes project root or is not a directory: ${clean}`);
  }
  return {
    relEntryDir: clean === './' ? '.' : clean,
    absEntryDir: realCandidate,
  };
}

function readLocalManifest(projectRoot) {
  const manifestPath = path.join(projectRoot, 'seeed-embedded.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function collectProjectFiles(rootDir, maxFiles = MAX_SCAN_FILES) {
  const files = [];
  const visit = (dir) => {
    if (files.length >= maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) return;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          visit(path.join(dir, entry.name));
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (SOURCE_EXTS.has(ext) || CONFIG_FILENAMES.has(entry.name)) {
        const fullPath = path.join(dir, entry.name);
        try {
          const stat = fs.statSync(fullPath);
          if (stat.size <= MAX_FILE_BYTES) {
            files.push(fullPath);
          }
        } catch {
          // Skip unreadable files.
        }
      }
    }
  };
  visit(rootDir);
  return files;
}

function detectFrameworksInDir(dir) {
  const found = new Set();
  const entries = (() => {
    try {
      return fs.readdirSync(dir);
    } catch {
      return [];
    }
  })();
  if (entries.some((f) => f.endsWith('.ino'))) found.add('arduino');
  if (entries.includes('platformio.ini')) found.add('platformio');
  if (entries.includes('CMakeLists.txt')) found.add('esp-idf');
  if (entries.includes('prj.conf')) found.add('zephyr');
  if (entries.some((f) => /\.ya?ml$/i.test(f))) {
    for (const f of entries.filter((name) => /\.ya?ml$/i.test(name)).slice(0, 5)) {
      try {
        const txt = fs.readFileSync(path.join(dir, f), 'utf8');
        if (/\besphome\s*:/i.test(txt)) found.add('esphome');
      } catch {
        // Ignore unreadable YAML.
      }
    }
  }
  if (entries.includes('code.py')) found.add('circuitpython');
  if (entries.includes('main.py') && !found.has('esp-idf')) found.add('micropython');
  return Array.from(found);
}

function findLineMatches(content, regex, relPath, limit = 5) {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const lines = content.split(/\r?\n/);
  const matches = [];
  for (let i = 0; i < lines.length; i += 1) {
    const lineRe = new RegExp(regex.source, flags.replace('g', ''));
    if (lineRe.test(lines[i])) {
      matches.push({ file: relPath, line: i + 1, text: lines[i].trim().slice(0, 160) });
      if (matches.length >= limit) break;
    }
  }
  return matches;
}

export function runPreflightCheck({
  projectRoot,
  entryDir,
  product,
  framework,
  buildCommand,
  fqbn,
  manifest,
}) {
  const activeManifest = manifest === undefined ? readLocalManifest(projectRoot) : manifest;
  const effectiveEntry = entryDir || activeManifest?.entryDir || '.';
  const { relEntryDir, absEntryDir } = resolveSafeEntryDir(projectRoot, effectiveEntry);

  const products = Array.from(
    new Set(
      [
        ...(product ? [String(product).toLowerCase().trim()] : []),
        ...(Array.isArray(activeManifest?.products) ? activeManifest.products.map((p) => String(p).toLowerCase()) : []),
      ].filter(Boolean),
    ),
  );
  const frameworks = Array.from(
    new Set(
      [
        ...(framework ? [String(framework).toLowerCase().trim()] : []),
        ...(Array.isArray(activeManifest?.frameworks) ? activeManifest.frameworks.map((f) => String(f).toLowerCase()) : []),
        ...detectFrameworksInDir(absEntryDir),
      ].filter(Boolean),
    ),
  );

  const effectiveBuildCmd = String(buildCommand || activeManifest?.buildCommand || '').trim();
  const effectiveFqbn = String(fqbn || activeManifest?.fqbn || '').trim();
  const files = collectProjectFiles(absEntryDir);

  const fileContents = files.map((filePath) => ({
    relPath: path.relative(projectRoot, filePath).split(path.sep).join('/'),
    ext: path.extname(filePath).toLowerCase(),
    name: path.basename(filePath),
    content: fs.readFileSync(filePath, 'utf8'),
  }));

  const combinedSource = fileContents.map((f) => f.content).join('\n');
  const configText = [
    effectiveBuildCmd,
    effectiveFqbn,
    ...fileContents
      .filter((f) => CONFIG_FILENAMES.has(f.name) || f.ext === '.yaml' || f.ext === '.yml' || f.ext === '.ini')
      .map((f) => f.content),
  ].join('\n');

  const blockers = [];
  const warnings = [];
  const pushIssue = (severity, id, message, fix, evidence = []) => {
    const item = { id, severity, message, fix, ...(evidence.length > 0 ? { evidence } : {}) };
    if (severity === 'blocker') blockers.push(item);
    else warnings.push(item);
  };

  // Evaluate built-in product rules.
  for (const prod of products) {
    const rules = PRODUCT_PREFLIGHT_RULES[prod] || [];
    for (const rule of rules) {
      if (rule.check === 'forbid_include_unless') {
        if (rule.allowIf && rule.allowIf.test(combinedSource)) continue;
        const hits = [];
        for (const f of fileContents) {
          hits.push(...findLineMatches(f.content, rule.pattern, f.relPath, 3));
        }
        if (hits.length > 0) {
          pushIssue(rule.severity, rule.id, rule.message, rule.fix, hits.slice(0, 5));
        }
      } else if (rule.check === 'require_flag') {
        if (!rule.patterns.some((re) => re.test(configText))) {
          pushIssue(rule.severity, rule.id, rule.message, rule.fix);
        }
      } else if (rule.check === 'pattern_without') {
        const hits = [];
        for (const f of fileContents) {
          hits.push(...findLineMatches(f.content, rule.pattern, f.relPath, 2));
        }
        if (hits.length > 0 && !rule.unless.test(combinedSource)) {
          pushIssue(rule.severity, rule.id, rule.message, rule.fix, hits.slice(0, 5));
        }
      } else if (rule.check === 'forbid_pattern') {
        const hits = [];
        for (const f of fileContents) {
          hits.push(...findLineMatches(f.content, rule.pattern, f.relPath, 3));
        }
        if (hits.length > 0) {
          pushIssue(rule.severity, rule.id, rule.message, rule.fix, hits.slice(0, 5));
        }
      } else if (rule.check === 'require_pattern') {
        if (!rule.patterns.some((re) => re.test(combinedSource))) {
          pushIssue(rule.severity, rule.id, rule.message, rule.fix);
        }
      } else if (rule.check === 'all_patterns_present') {
        if (rule.patterns.every((re) => re.test(combinedSource))) {
          pushIssue(rule.severity, rule.id, rule.message, rule.fix);
        }
      } else if (rule.check === 'forbid_root_build_with_subdirs') {
        if (relEntryDir === '.') {
          const present = rule.subdirs.filter((sub) => fs.existsSync(path.join(projectRoot, sub)));
          if (present.length > 0) {
            pushIssue(rule.severity, rule.id, rule.message, rule.fix, present.map((sub) => ({ file: sub, line: 0, text: 'example subdirectory' })));
          }
        }
      }
    }
  }

  // Evaluate manifest-declared debug.preflightChecks.
  const customChecks = Array.isArray(activeManifest?.debug?.preflightChecks)
    ? activeManifest.debug.preflightChecks
    : [];
  customChecks.forEach((check, idx) => {
    const id = `manifest-check-${idx + 1}`;
    const value = String(check.value || '');
    const reason = String(check.reason || 'Failed manifest preflight check.');
    if (check.type === 'require_flag') {
      if (!configText.includes(value)) {
        pushIssue('blocker', id, reason, `Add required build flag/setting: ${value}`);
      }
    } else if (check.type === 'forbid_include') {
      const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const incRe = new RegExp(`#include\\s*${escaped}`);
      const hits = [];
      for (const f of fileContents) {
        hits.push(...findLineMatches(f.content, incRe, f.relPath, 3));
      }
      if (hits.length > 0) {
        pushIssue('blocker', id, reason, `Remove forbidden include: ${value}`, hits.slice(0, 5));
      }
    } else if (check.type === 'require_include') {
      const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const incRe = new RegExp(`#include\\s*${escaped}`);
      if (!incRe.test(combinedSource)) {
        pushIssue('warning', id, reason, `Add required include: ${value}`);
      }
    } else if (check.type === 'forbid_pattern') {
      const re = new RegExp(value);
      const hits = [];
      for (const f of fileContents) {
        hits.push(...findLineMatches(f.content, re, f.relPath, 3));
      }
      if (hits.length > 0) {
        pushIssue('blocker', id, reason, `Remove code matching forbidden pattern: ${value}`, hits.slice(0, 5));
      }
    } else if (check.type === 'require_pattern') {
      const re = new RegExp(value);
      if (!re.test(combinedSource)) {
        pushIssue('warning', id, reason, `Add code matching required pattern: ${value}`);
      }
    }
  });

  return {
    ok: blockers.length === 0,
    projectDir: projectRoot,
    entryDir: relEntryDir,
    products,
    frameworks,
    checkedFiles: files.length,
    blockers,
    warnings,
  };
}

export function parseBuildDiagnostics(rawOutput) {
  const text = String(rawOutput || '');
  const lines = text.split(/\r?\n/);
  const errors = [];
  const warnings = [];
  const memoryUsage = [];

  const diagRe = /^([^\s:][^:]*):(\d+):(?:(\d+):)?\s*(fatal error|error|warning):\s*(.+)$/i;
  const idfMemRe = /(?:Used static|Flash|RAM|Sketch uses|Global variables use)/i;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(diagRe);
    if (match) {
      const entry = {
        file: match[1],
        line: Number(match[2]),
        column: match[3] ? Number(match[3]) : null,
        message: match[5],
      };
      if (/error/i.test(match[4])) {
        if (errors.length < 30) errors.push(entry);
      } else if (warnings.length < 20) {
        warnings.push(entry);
      }
      continue;
    }
    if (/^(?:ERROR|FAILED|ninja:\s*build stopped|collect2:\s*error|undefined reference)/i.test(line)) {
      if (errors.length < 30) {
        errors.push({ file: null, line: null, column: null, message: line.slice(0, 240) });
      }
    }
    if (idfMemRe.test(line) && memoryUsage.length < 8) {
      memoryUsage.push(line.slice(0, 200));
    }
  }

  return {
    errorCount: errors.length,
    warningCount: warnings.length,
    errors,
    warnings,
    memoryUsage,
    tail: lines.slice(-30).join('\n').slice(-4000),
  };
}

export function analyzeSerialLog(rawLog, { readyPattern = DEFAULT_READY_PATTERN, expectPattern = null } = {}) {
  const text = String(rawLog || '');
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\u0000/g, '').trimEnd())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    return {
      status: 'no_output',
      matchedReady: false,
      matchedExpect: false,
      diagFields: {},
      resetCount: 0,
      issues: [],
      backtrace: [],
      logLines: [],
    };
  }

  const diagFields = {};
  const backtrace = [];
  let resetCount = 0;

  for (const line of lines) {
    if (/\brst:0x[0-9a-f]+/i.test(line) || /\bESP-ROM:/i.test(line)) {
      resetCount += 1;
    }
    if (/^Backtrace:/i.test(line) || /^0x[0-9a-f]{8}:0x[0-9a-f]{8}/i.test(line)) {
      if (backtrace.length < 20) backtrace.push(line.slice(0, 300));
    }
    const diagMatch = line.match(/\[SEEED_DIAG\]\s*(.+)$/);
    if (diagMatch) {
      const pairs = diagMatch[1].match(/[a-zA-Z0-9_.-]+=[^\s;]+/g) || [];
      for (const pair of pairs) {
        const eq = pair.indexOf('=');
        if (eq > 0) {
          diagFields[pair.slice(0, eq)] = pair.slice(eq + 1);
        }
      }
    }
  }

  const issues = [];
  for (const sig of LOG_SIGNATURES) {
    const match = text.match(sig.pattern);
    if (match) {
      issues.push({
        id: sig.id,
        severity: sig.severity,
        status: sig.status,
        summary: sig.summary,
        excerpt: match[0].slice(0, 200),
        query: sig.query,
        action: sig.action,
      });
    }
  }

  let matchedReady = false;
  if (readyPattern) {
    try {
      matchedReady = new RegExp(readyPattern).test(text);
    } catch {
      matchedReady = text.includes(readyPattern);
    }
  }

  let matchedExpect = false;
  if (expectPattern) {
    try {
      matchedExpect = new RegExp(expectPattern).test(text);
    } catch {
      matchedExpect = text.includes(expectPattern);
    }
  }

  let status = 'running';
  if (issues.some((i) => i.status === 'panic')) {
    status = 'panic';
  } else if (issues.some((i) => i.status === 'brownout')) {
    status = 'brownout';
  } else if (resetCount >= 2 && !matchedReady) {
    status = 'crash_loop';
  } else if (issues.some((i) => i.status === 'runtime_error')) {
    status = 'runtime_error';
  } else if (issues.some((i) => i.status === 'bus_error')) {
    status = 'bus_error';
  } else if (matchedReady || matchedExpect) {
    status = 'healthy';
  }

  return {
    status,
    matchedReady,
    matchedExpect,
    diagFields,
    resetCount,
    issues,
    backtrace,
    logLines: lines.slice(-120),
  };
}

function matchUsbProfile(vid, pid, productName = '') {
  const normVid = String(vid || '').toLowerCase().replace(/^0x/, '').padStart(4, '0');
  const normPid = String(pid || '').toLowerCase().replace(/^0x/, '').padStart(4, '0');
  const exact = USB_DEVICE_PROFILES.find((p) => p.vid === normVid && p.pid && p.pid === normPid);
  const fallback = USB_DEVICE_PROFILES.find((p) => p.vid === normVid && !p.pid);
  const profile = exact || fallback;
  if (!profile) return null;

  if (Array.isArray(profile.productMatchers) && productName) {
    const sub = profile.productMatchers.find((m) => m.re.test(productName));
    if (sub) {
      return {
        vendor: profile.vendor,
        hint: sub.hint,
        products: sub.products,
      };
    }
  }
  return {
    vendor: profile.vendor,
    hint: profile.hint,
    products: profile.products,
  };
}

function listMacUsbMetadata() {
  try {
    const out = execFileSync('ioreg', ['-p', 'IOUSB', '-l', '-w', '0'], {
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const devices = [];
    const blocks = out.split(/\+\-o\s+/);
    for (const block of blocks) {
      const vidMatch = block.match(/"idVendor"\s*=\s*(\d+)/);
      const pidMatch = block.match(/"idProduct"\s*=\s*(\d+)/);
      if (!vidMatch || !pidMatch) continue;
      const vid = Number(vidMatch[1]).toString(16).padStart(4, '0');
      const pid = Number(pidMatch[1]).toString(16).padStart(4, '0');
      const prodMatch = block.match(/"USB Product Name"\s*=\s*"([^"]+)"/) || block.match(/"kUSBProductString"\s*=\s*"([^"]+)"/);
      const matched = matchUsbProfile(vid, pid, prodMatch ? prodMatch[1] : '');
      if (matched) {
        devices.push({
          vid: `0x${vid}`,
          pid: `0x${pid}`,
          productName: prodMatch ? prodMatch[1] : null,
          ...matched,
        });
      }
    }
    return devices;
  } catch {
    return [];
  }
}

export function detectSerialPorts() {
  const ports = [];
  if (process.platform === 'darwin') {
    const usbHints = listMacUsbMetadata();
    try {
      const entries = fs.readdirSync('/dev');
      for (const name of entries) {
        if (!/^cu\.(?:usbmodem|usbserial|SLAB_USBtoUART|wchusbserial)/i.test(name)) continue;
        const portPath = `/dev/${name}`;
        let matched = null;
        if (/wchusbserial/i.test(name)) matched = matchUsbProfile('1a86', '7523', name);
        else if (/SLAB_USBtoUART/i.test(name)) matched = matchUsbProfile('10c4', 'ea60', name);
        else if (usbHints.length === 1) matched = usbHints[0];
        ports.push({
          port: portPath,
          ...(matched ? { vendor: matched.vendor, hint: matched.hint, possibleProducts: matched.products } : {}),
        });
      }
    } catch {
      // Ignore /dev scan failure.
    }
    return { ports, usbDevices: usbHints };
  }

  if (process.platform === 'linux') {
    const byIdMap = new Map();
    try {
      const byIdDir = '/dev/serial/by-id';
      if (fs.existsSync(byIdDir)) {
        for (const name of fs.readdirSync(byIdDir)) {
          const full = path.join(byIdDir, name);
          const resolved = fs.realpathSync(full);
          byIdMap.set(resolved, name);
        }
      }
    } catch {
      // Ignore by-id failure.
    }
    try {
      for (const name of fs.readdirSync('/dev')) {
        if (!/^(?:ttyACM|ttyUSB)\d+$/.test(name)) continue;
        const portPath = `/dev/${name}`;
        const label = byIdMap.get(portPath) || '';
        let matched = null;
        if (/seeed/i.test(label)) matched = matchUsbProfile('2886', '0000', label);
        else if (/espressif|usb_jtag/i.test(label)) matched = matchUsbProfile('303a', '1001', label);
        else if (/1a86|ch340|ch341/i.test(label)) matched = matchUsbProfile('1a86', '7523', label);
        else if (/cp210/i.test(label)) matched = matchUsbProfile('10c4', 'ea60', label);
        ports.push({
          port: portPath,
          ...(label ? { label } : {}),
          ...(matched ? { vendor: matched.vendor, hint: matched.hint, possibleProducts: matched.products } : {}),
        });
      }
    } catch {
      // Ignore /dev scan failure.
    }
    return { ports, usbDevices: [] };
  }

  return { ports, usbDevices: [] };
}

function detectToolchains() {
  const specs = [
    { name: 'arduino-cli', args: ['version'] },
    { name: 'idf.py', args: ['--version'] },
    { name: 'pio', args: ['--version'] },
    { name: 'esphome', args: ['version'] },
    { name: 'esptool', args: ['version'] },
    { name: 'esptool.py', args: ['version'] },
    { name: 'west', args: ['--version'] },
    { name: 'mpremote', args: ['--version'] },
    { name: 'python3', args: ['--version'] },
  ];

  const found = {};
  for (const tool of specs) {
    const res = spawnSync(tool.name, tool.args, {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (res.error || res.status !== 0) {
      found[tool.name] = { available: false };
      continue;
    }
    const line = `${res.stdout || ''}\n${res.stderr || ''}`.trim().split(/\r?\n/)[0] || 'installed';
    found[tool.name] = { available: true, version: line.slice(0, 120) };
  }

  const pySerialCheck = spawnSync('python3', ['-c', 'import serial; print(serial.__version__)'], {
    encoding: 'utf8',
    timeout: 3000,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  found.pyserial =
    !pySerialCheck.error && pySerialCheck.status === 0
      ? { available: true, version: (pySerialCheck.stdout || '').trim() }
      : { available: false };

  return found;
}

function assertSafeCommand(command, { allowErase = false } = {}) {
  const trimmed = String(command || '').trim();
  if (!trimmed) throw new Error('Command must be non-empty.');
  if (DANGEROUS_CMD_RE.test(trimmed)) {
    throw new Error(`Command rejected by safety guard: ${trimmed}`);
  }
  if (!allowErase && ERASE_FLASH_RE.test(trimmed)) {
    throw new Error('Full flash erase requires explicit eraseFlash: true.');
  }
  return trimmed;
}

function runCommandWithTimeout(command, cwd, timeoutSec) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const child = spawn(command, {
      cwd,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CI: '1' },
    });

    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;

    const append = (chunk, target) => {
      const str = chunk.toString('utf8');
      if (target === 'out') {
        if (stdout.length + str.length > MAX_OUTPUT_BYTES) {
          stdout = (stdout + str).slice(-MAX_OUTPUT_BYTES);
          truncated = true;
        } else {
          stdout += str;
        }
      } else if (stderr.length + str.length > MAX_OUTPUT_BYTES) {
        stderr = (stderr + str).slice(-MAX_OUTPUT_BYTES);
        truncated = true;
      } else {
        stderr += str;
      }
    };

    child.stdout.on('data', (d) => append(d, 'out'));
    child.stderr.on('data', (d) => append(d, 'err'));

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 2000).unref();
    }, timeoutSec * 1000);

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        exitCode: -1,
        durationMs: Date.now() - startedAt,
        timedOut: false,
        truncated,
        output: `${stdout}\n${stderr}\n${err.message}`.trim(),
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: typeof code === 'number' ? code : -1,
        durationMs: Date.now() - startedAt,
        timedOut,
        truncated,
        output: `${stdout}\n${stderr}`.trim(),
      });
    });
  });
}

function captureSerialWithPySerial({ port, baud, monitorSeconds, readyPattern, expectPattern, pulseReset }) {
  const pyScript = `
import json, re, sys, time
import serial

port = sys.argv[1]
baud = int(sys.argv[2])
timeout_sec = float(sys.argv[3])
ready_re = re.compile(sys.argv[4]) if sys.argv[4] else None
expect_re = re.compile(sys.argv[5]) if sys.argv[5] else None
pulse_reset = sys.argv[6] == "1"

lines = []
total_bytes = 0
max_bytes = 131072
truncated = False
early_stop = False

with serial.Serial(port, baud, timeout=0.25) as ser:
    if pulse_reset:
        ser.dtr = False
        ser.rts = True
        time.sleep(0.1)
        ser.rts = False
        ser.dtr = False
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        raw = ser.readline()
        if not raw:
            continue
        text = raw.decode("utf-8", errors="replace").rstrip("\\r\\n")
        if text:
            lines.append(text)
            total_bytes += len(text)
            if total_bytes >= max_bytes:
                truncated = True
                break
            if ready_re and ready_re.search(text):
                early_stop = True
                break
            if expect_re and expect_re.search(text):
                early_stop = True
                break

print(json.dumps({"lines": lines, "truncated": truncated, "earlyStop": early_stop}))
`;

  const res = spawnSync(
    'python3',
    [
      '-c',
      pyScript,
      port,
      String(baud),
      String(monitorSeconds),
      readyPattern || '',
      expectPattern || '',
      pulseReset ? '1' : '0',
    ],
    {
      encoding: 'utf8',
      timeout: (monitorSeconds + 10) * 1000,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  if (res.error) {
    return { ok: false, error: res.error.message, raw: '', truncated: false };
  }
  if (res.status !== 0) {
    return {
      ok: false,
      error: (res.stderr || res.stdout || `pyserial exited with ${res.status}`).trim().slice(0, 500),
      raw: '',
      truncated: false,
    };
  }
  try {
    const parsed = JSON.parse(res.stdout);
    return {
      ok: true,
      raw: Array.isArray(parsed.lines) ? parsed.lines.join('\n') : '',
      truncated: Boolean(parsed.truncated),
      earlyStop: Boolean(parsed.earlyStop),
    };
  } catch (err) {
    return { ok: false, error: `Failed to parse serial output: ${err.message}`, raw: res.stdout || '', truncated: false };
  }
}

function parsePitfallsFromAgents(projectRoot) {
  const agentsPath = path.join(projectRoot, 'AGENTS.md');
  if (!fs.existsSync(agentsPath)) return [];
  const text = fs.readFileSync(agentsPath, 'utf8');
  const match = text.match(/^##\s+Known Pitfalls\s*$/m);
  if (!match) return [];
  const section = text.slice(match.index + match[0].length).split(/^##\s+/m)[0];
  const rows = [];
  for (const line of section.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) continue;
    const cols = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    if (cols.length !== 3) continue;
    if (/^symptom$/i.test(cols[0]) || /^[-:\s]+$/.test(cols[0])) continue;
    rows.push({ symptom: cols[0], rootCause: cols[1], correctPractice: cols[2] });
  }
  return rows;
}

export function createDebugTools(store, { workspaceRoot = null } = {}) {
  function resolveBuildCommand({ absEntryDir, framework, buildCommand, fqbn, manifest }) {
    if (buildCommand) return assertSafeCommand(buildCommand);
    if (manifest?.buildCommand) return assertSafeCommand(manifest.buildCommand);
    const activeFqbn = fqbn || manifest?.fqbn || '';
    const fw = framework || manifest?.frameworks?.[0] || detectFrameworksInDir(absEntryDir)[0] || '';
    if (fw === 'arduino') {
      if (!activeFqbn) throw new Error('Arduino build requires `fqbn` (or `buildCommand` / `seeed-embedded.json`).');
      return assertSafeCommand(`arduino-cli compile --fqbn ${activeFqbn} .`);
    }
    if (fw === 'esp-idf') return 'idf.py build';
    if (fw === 'platformio') return 'pio run';
    if (fw === 'esphome') {
      const yaml = fs.readdirSync(absEntryDir).find((f) => /\.ya?ml$/i.test(f));
      if (!yaml) throw new Error('ESPHome build requires a YAML config file in entryDir or an explicit buildCommand.');
      return assertSafeCommand(`esphome compile ${yaml}`);
    }
    throw new Error('Could not infer buildCommand. Pass `buildCommand` explicitly or define it in seeed-embedded.json.');
  }

  function resolveFlashCommand({ absEntryDir, framework, flashCommand, port, fqbn, manifest, eraseFlash }) {
    if (flashCommand) {
      const cmd = flashCommand.replace(/\{port\}/g, port);
      return assertSafeCommand(cmd, { allowErase: eraseFlash });
    }
    if (manifest?.flashCommand) {
      const cmd = manifest.flashCommand.replace(/\{port\}/g, port);
      return assertSafeCommand(cmd, { allowErase: eraseFlash });
    }
    const activeFqbn = fqbn || manifest?.fqbn || '';
    const fw = framework || manifest?.frameworks?.[0] || detectFrameworksInDir(absEntryDir)[0] || '';
    if (fw === 'arduino') {
      if (!activeFqbn) throw new Error('Arduino flash requires `fqbn` (or `flashCommand`).');
      return assertSafeCommand(`arduino-cli upload -p ${port} --fqbn ${activeFqbn} .`, { allowErase: eraseFlash });
    }
    if (fw === 'esp-idf') return assertSafeCommand(`idf.py -p ${port} flash`, { allowErase: eraseFlash });
    if (fw === 'platformio') return assertSafeCommand(`pio run -t upload --upload-port ${port}`, { allowErase: eraseFlash });
    if (fw === 'esphome') {
      const yaml = fs.readdirSync(absEntryDir).find((f) => /\.ya?ml$/i.test(f));
      if (!yaml) throw new Error('ESPHome flash requires a YAML config file in entryDir or an explicit flashCommand.');
      return assertSafeCommand(`esphome run ${yaml} --device ${port}`, { allowErase: eraseFlash });
    }
    throw new Error('Could not infer flashCommand. Pass `flashCommand` explicitly or define it in seeed-embedded.json.');
  }

  async function inspectHardware({ projectDir } = {}) {
    const { ports, usbDevices } = detectSerialPorts();
    const toolchains = detectToolchains();
    let project = null;
    if (projectDir) {
      const root = resolveSafeProjectDir(projectDir, workspaceRoot);
      const manifest = readLocalManifest(root);
      const detectedFrameworks = detectFrameworksInDir(root);
      project = {
        projectDir: root,
        hasManifest: Boolean(manifest),
        hasAgentsMd: fs.existsSync(path.join(root, 'AGENTS.md')),
        hasClaudeMd: fs.existsSync(path.join(root, 'CLAUDE.md')),
        detectedFrameworks,
        manifest: manifest
          ? {
              id: manifest.id,
              products: manifest.products,
              frameworks: manifest.frameworks,
              entryDir: manifest.entryDir || '.',
              hasDebugConfig: Boolean(manifest.debug),
            }
          : null,
      };
    }

    const queryProducts = project?.manifest?.products || usbDevices.flatMap((d) => d.products || []);
    const guardrailQuery = queryProducts[0] || '';
    const guardrails = guardrailQuery ? store.getGuardrails({ query: guardrailQuery }) : null;

    return {
      platform: process.platform,
      workspaceRoot: workspaceRoot || null,
      ports,
      usbDevices,
      toolchains,
      project,
      guardrailsPreview: guardrails
        ? {
            query: guardrailQuery,
            wikiCount: guardrails.wikiGuardrails.length,
            repoCount: guardrails.repoGuidance.length,
          }
        : null,
    };
  }

  async function preflightCheck({ projectDir, entryDir, product, framework, buildCommand, fqbn } = {}) {
    const root = resolveSafeProjectDir(projectDir, workspaceRoot);
    return runPreflightCheck({ projectRoot: root, entryDir, product, framework, buildCommand, fqbn });
  }

  async function buildFirmware({ projectDir, entryDir, framework, buildCommand, fqbn, timeoutSec } = {}) {
    const root = resolveSafeProjectDir(projectDir, workspaceRoot);
    const manifest = readLocalManifest(root);
    const { relEntryDir, absEntryDir } = resolveSafeEntryDir(root, entryDir || manifest?.entryDir || '.');
    const command = resolveBuildCommand({ absEntryDir, framework, buildCommand, fqbn, manifest });
    const timeout = clampInt(timeoutSec, DEFAULT_BUILD_TIMEOUT_SEC, 5, MAX_BUILD_TIMEOUT_SEC);
    const result = await runCommandWithTimeout(command, absEntryDir, timeout);
    const diagnostics = parseBuildDiagnostics(result.output);
    return {
      ok: result.exitCode === 0 && !result.timedOut,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
      command,
      cwd: relEntryDir,
      truncated: result.truncated,
      ...diagnostics,
    };
  }

  async function flashAndMonitor({
    projectDir,
    entryDir,
    framework,
    flash = true,
    flashCommand,
    port,
    fqbn,
    baud,
    monitorSeconds,
    readyPattern,
    expectPattern,
    pulseReset = false,
    eraseFlash = false,
    timeoutSec,
  } = {}) {
    const root = resolveSafeProjectDir(projectDir, workspaceRoot);
    const manifest = readLocalManifest(root);
    const { relEntryDir, absEntryDir } = resolveSafeEntryDir(root, entryDir || manifest?.entryDir || '.');

    let targetPort = port ? String(port).trim() : '';
    if (!targetPort) {
      const detected = detectSerialPorts().ports;
      if (detected.length === 1) {
        targetPort = detected[0].port;
      } else {
        throw new Error(
          detected.length === 0
            ? 'No USB serial port detected. Connect the board and pass `port` explicitly.'
            : `Multiple serial ports detected (${detected.map((p) => p.port).join(', ')}). Pass \`port\` explicitly.`,
        );
      }
    }

    let flashResult = null;
    if (flash !== false) {
      const command = resolveFlashCommand({
        absEntryDir,
        framework,
        flashCommand,
        port: targetPort,
        fqbn,
        manifest,
        eraseFlash: Boolean(eraseFlash),
      });
      const timeout = clampInt(timeoutSec, DEFAULT_BUILD_TIMEOUT_SEC, 5, MAX_BUILD_TIMEOUT_SEC);
      const execRes = await runCommandWithTimeout(command, absEntryDir, timeout);
      flashResult = {
        ok: execRes.exitCode === 0 && !execRes.timedOut,
        exitCode: execRes.exitCode,
        timedOut: execRes.timedOut,
        durationMs: execRes.durationMs,
        command,
        cwd: relEntryDir,
        tail: execRes.output.split(/\r?\n/).slice(-25).join('\n').slice(-3000),
      };
      if (!flashResult.ok) {
        return {
          ok: false,
          status: 'flash_failed',
          flashed: false,
          port: targetPort,
          flashResult,
        };
      }
    }

    const effectiveBaud = clampInt(baud ?? manifest?.debug?.serialBaud, 115200, 300, 4000000);
    const effectiveMonitorSec = clampInt(monitorSeconds ?? manifest?.debug?.bootTimeoutSec, 10, 1, 60);
    const effectiveReady = readyPattern || manifest?.debug?.readyPattern || DEFAULT_READY_PATTERN;
    const captured = captureSerialWithPySerial({
      port: targetPort,
      baud: effectiveBaud,
      monitorSeconds: effectiveMonitorSec,
      readyPattern: effectiveReady,
      expectPattern: expectPattern || null,
      pulseReset: Boolean(pulseReset),
    });

    if (!captured.ok) {
      return {
        ok: false,
        status: 'monitor_error',
        flashed: Boolean(flashResult?.ok),
        port: targetPort,
        baud: effectiveBaud,
        flashResult,
        monitorError: captured.error,
      };
    }

    const analysis = analyzeSerialLog(captured.raw, {
      readyPattern: effectiveReady,
      expectPattern: expectPattern || null,
    });

    return {
      ok: analysis.status === 'healthy' || analysis.status === 'running',
      flashed: Boolean(flashResult?.ok),
      port: targetPort,
      baud: effectiveBaud,
      monitorSeconds: effectiveMonitorSec,
      earlyStop: Boolean(captured.earlyStop),
      truncated: Boolean(captured.truncated),
      flashResult,
      ...analysis,
    };
  }

  async function diagnoseFailure({ log = '', errorText = '', projectDir, product, framework } = {}) {
    const combined = `${log || ''}\n${errorText || ''}`.trim();
    const serialAnalysis = analyzeSerialLog(combined);
    const buildDiagnostics = parseBuildDiagnostics(combined);

    let localPitfalls = [];
    if (projectDir) {
      const root = resolveSafeProjectDir(projectDir, workspaceRoot);
      localPitfalls = parsePitfallsFromAgents(root);
    }

    const searchTerms = [
      product || '',
      framework || '',
      ...serialAnalysis.issues.map((i) => i.query),
      ...(buildDiagnostics.errors.slice(0, 2).map((e) => e.message)),
    ]
      .filter(Boolean)
      .join(' ')
      .slice(0, 200);

    const guardrails = searchTerms
      ? store.getGuardrails({ query: product || searchTerms })
      : { wikiGuardrails: [], repoGuidance: [] };
    const docs = searchTerms ? store.searchDocs({ query: searchTerms, limit: 3 }) : { results: [] };

    const lowerCombined = combined.toLowerCase();
    const matchedPitfalls = localPitfalls.filter((row) => {
      const words = row.symptom.toLowerCase().split(/\s+/).filter((w) => w.length >= 4);
      return words.some((w) => lowerCombined.includes(w));
    });

    const recommendedActions = Array.from(
      new Set([
        ...serialAnalysis.issues.map((i) => i.action),
        ...(buildDiagnostics.errors.length > 0 ? ['Fix the first compiler error reported in buildDiagnostics.errors before rebuilding.'] : []),
        ...matchedPitfalls.map((p) => p.correctPractice),
      ]),
    );

    const topIssue = serialAnalysis.issues[0];
    const topBuildError = buildDiagnostics.errors[0];
    const summary = topIssue
      ? topIssue.summary
      : topBuildError
        ? `Build error: ${topBuildError.message}`
        : `Log status: ${serialAnalysis.status}`;

    const suggestedPitfallRow =
      topIssue || topBuildError
        ? `| ${(topIssue ? topIssue.summary : topBuildError.message).replace(/\|/g, '/').slice(0, 80)} | <confirmed root cause> | ${(recommendedActions[0] || '<verified fix>').replace(/\|/g, '/').slice(0, 120)} |`
        : null;

    return {
      summary,
      status: topBuildError && serialAnalysis.status === 'no_output' ? 'build_error' : serialAnalysis.status,
      matchedSignatures: serialAnalysis.issues,
      buildDiagnostics,
      matchedPitfalls,
      matchedGuardrails: {
        wiki: guardrails.wikiGuardrails.slice(0, 4),
        repo: guardrails.repoGuidance.slice(0, 4),
      },
      relatedDocs: docs.results,
      recommendedActions,
      suggestedPitfallRow,
    };
  }

  return {
    inspectHardware,
    preflightCheck,
    buildFirmware,
    flashAndMonitor,
    diagnoseFailure,
  };
}
