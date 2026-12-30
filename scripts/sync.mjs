#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SOURCES_PATH = path.join(ROOT_DIR, 'registry', 'sources.json');
const SCHEMA_PATH = path.join(ROOT_DIR, 'schema', 'seeed-embedded.schema.json');
const OUTPUT_PATH = path.join(ROOT_DIR, 'data', 'index.json');

const MAX_README_CHARS = 2500;
const MAX_AGENTS_CHARS = 3000;
const MAX_DEMOS_PER_REPO = 60;
const MAX_KEY_FILES_PER_DEMO = 5;
const REPO_CONCURRENCY = 4;

const PRODUCT_PATH_PATTERNS = [
  [/\be1001\b|e1001[_-]/, 'reterminal-e1001'],
  [/\be1002\b|e1002[_-]/, 'reterminal-e1002'],
  [/\be1003\b|e1003[_-]/, 'reterminal-e1003'],
  [/\be1004\b|e1004[_-]/, 'reterminal-e1004'],
  [/\bd1001\b|d1001[_-]/, 'reterminal-d1001'],
  [/sticky/, 'reterminal-sticky'],
  [/indicator/, 'sensecap-indicator'],
  [/watcher/, 'sensecap-watcher'],
  [/esp32[_-]?c3/, 'xiao-esp32c3'],
  [/esp32[_-]?c5/, 'xiao-esp32c5'],
  [/esp32[_-]?c6/, 'xiao-esp32c6'],
  [/esp32[_-]?s3/, 'xiao-esp32s3'],
  [/rp2040/, 'xiao-rp2040'],
  [/rp2350/, 'xiao-rp2350'],
  [/nrf52840/, 'xiao-nrf52840'],
  [/nrf54l15/, 'xiao-nrf54l15'],
  [/nrf54lm20a/, 'xiao-nrf54lm20a'],
  [/ra4m1/, 'xiao-ra4m1'],
  [/mg24/, 'xiao-mg24'],
  [/samd21/, 'xiao-samd21'],
  [/ch32x035/, 'xiao-ch32x035'],
  [/stm32c5/, 'xiao-stm32c5'],
  [/mr24hpc1/, 'mr24hpc1'],
  [/mr60bha2/, 'mr60bha2'],
  [/mr60fda2/, 'mr60fda2'],
  [/iot[_-]?button/, 'iot-button'],
  [/wio[_-]?terminal/, 'wio-terminal'],
  [/debug[_-]?mate/, 'xiao-debug-mate'],
];

const PRODUCT_LINE_MAP = {
  'llms-xiao.txt': 'xiao',
  'llms-grove.txt': 'grove',
  'llms-displays.txt': 'displays',
  'llms-mcu-sensors.txt': 'mcu-sensors',
};

const SKIP_DIR_SEGMENTS = new Set([
  'node_modules',
  '.git',
  '__pycache__',
  'build',
  'dist',
  'assets',
  'images',
  'img',
  'media',
  'fonts',
  'static',
  'micropython',
  'components',
  'tools',
  'old_code',
  'docs-site',
  'api',
  'src',
  'include',
  'test',
  'tests',
  'common',
]);

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function encodeRepoPath(filePath) {
  return String(filePath)
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function trimText(text, maxChars) {
  const clean = String(text || '').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars).trimEnd()}\n... [truncated]`;
}

function getGitHubToken() {
  const envToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (envToken && envToken.trim()) return envToken.trim();
  try {
    const token = execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return token || null;
  } catch {
    return null;
  }
}

function validateSources(sources) {
  const errors = [];
  if (!sources || typeof sources !== 'object') {
    return ['registry/sources.json must contain a JSON object'];
  }
  if (sources.schemaVersion !== '1.0') {
    errors.push('schemaVersion must be "1.0"');
  }
  if (!sources.wiki || typeof sources.wiki !== 'object') {
    errors.push('wiki section is required');
  } else {
    if (typeof sources.wiki.baseUrl !== 'string' || !sources.wiki.baseUrl.startsWith('http')) {
      errors.push('wiki.baseUrl must be an http(s) URL');
    }
    if (typeof sources.wiki.rootIndex !== 'string' || !sources.wiki.rootIndex.trim()) {
      errors.push('wiki.rootIndex must be a non-empty filename');
    }
    if (!Array.isArray(sources.wiki.subIndexes)) {
      errors.push('wiki.subIndexes must be an array');
    }
  }
  if (!sources.discovery || typeof sources.discovery !== 'object') {
    errors.push('discovery section is required');
  } else {
    if (!Array.isArray(sources.discovery.githubOrgs)) {
      errors.push('discovery.githubOrgs must be an array');
    }
    if (typeof sources.discovery.topic !== 'string' || !sources.discovery.topic.trim()) {
      errors.push('discovery.topic must be a non-empty string');
    }
  }
  if (!Array.isArray(sources.repos)) {
    errors.push('repos must be an array');
  } else {
    for (const entry of sources.repos) {
      if (!entry || typeof entry.repo !== 'string' || !/^[^/]+\/[^/]+$/.test(entry.repo)) {
        errors.push(`Invalid repo entry: ${JSON.stringify(entry?.repo)}`);
      }
    }
  }
  return errors;
}

function validateSchema(schema) {
  const errors = [];
  if (!schema || typeof schema !== 'object') {
    return ['schema/seeed-embedded.schema.json must contain a JSON object'];
  }
  if (schema.type !== 'object' || !Array.isArray(schema.required)) {
    errors.push('schema/seeed-embedded.schema.json must define an object schema with required fields');
  }
  return errors;
}

function inspectLocalWikiIndexes(wiki) {
  const buildDir = wiki.localBuildDir
    ? path.resolve(ROOT_DIR, wiki.localBuildDir)
    : null;
  const exists = Boolean(buildDir && fs.existsSync(buildDir));
  const subIndexesFound = [];
  const subIndexesMissing = [];

  for (const name of wiki.subIndexes || []) {
    if (exists && fs.existsSync(path.join(buildDir, name))) {
      subIndexesFound.push(name);
    } else {
      subIndexesMissing.push(name);
    }
  }

  return {
    localBuildDir: buildDir,
    localBuildDirExists: exists,
    rootIndexFound: Boolean(exists && fs.existsSync(path.join(buildDir, wiki.rootIndex))),
    subIndexesFound,
    subIndexesMissing,
  };
}

async function fetchText(url, headers = {}) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'seeed-embedded-mcp-sync/0.1',
      ...headers,
    },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.text();
}

async function fetchJson(url, token) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'seeed-embedded-mcp-sync/0.1',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { headers });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

async function fetchRawRepoFile(repo, branch, filePath, token) {
  const url = `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/${encodeRepoPath(filePath)}`;
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetchText(url, headers);
}

function getCachedWikiSubIndex(existingIndex, fileName) {
  if (!existingIndex || !existingIndex.wiki) return null;
  const productLine = PRODUCT_LINE_MAP[fileName] || fileName.replace(/^llms-|\.txt$/g, '');
  const docs = (existingIndex.wiki.docs || []).filter((doc) => doc.indexFile === fileName);
  const guardrails = existingIndex.wiki.guardrails?.[productLine];
  if (docs.length === 0 && !Array.isArray(guardrails)) {
    return null;
  }
  return {
    productLine,
    indexFile: fileName,
    guardrails: Array.isArray(guardrails) ? guardrails : [],
    docs,
  };
}

async function loadWikiSubIndex(wiki, fileName, existingIndex) {
  const buildDir = wiki.localBuildDir ? path.resolve(ROOT_DIR, wiki.localBuildDir) : null;
  if (buildDir) {
    const localPath = path.join(buildDir, fileName);
    if (fs.existsSync(localPath)) {
      const parsed = parseLlmsSubIndex(fs.readFileSync(localPath, 'utf8'), fileName);
      return { source: 'local', parsed };
    }
  }

  const remoteUrl = new URL(`/${fileName}`, wiki.baseUrl).toString();
  try {
    const content = await fetchText(remoteUrl);
    return { source: 'remote', parsed: parseLlmsSubIndex(content, fileName) };
  } catch (err) {
    const cached = getCachedWikiSubIndex(existingIndex, fileName);
    if (cached) {
      console.error(`[sync] Warning: ${err.message}; reusing cached Wiki entries for ${fileName}`);
      return { source: 'cached-fallback', parsed: cached };
    }
    throw err;
  }
}

function parseLlmsSubIndex(content, indexFile) {
  const productLine = PRODUCT_LINE_MAP[indexFile] || indexFile.replace(/^llms-|\.txt$/g, '');
  const lines = String(content || '').split(/\r?\n/);
  let section = '';
  let subsection = '';
  const guardrails = [];
  const docs = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

    if (line.startsWith('## ')) {
      section = line.slice(3).trim();
      subsection = '';
      continue;
    }
    if (line.startsWith('### ')) {
      subsection = line.slice(4).trim();
      continue;
    }

    if (/^hardware guardrails$/i.test(section) && line.startsWith('- ')) {
      guardrails.push(line.slice(2).trim());
      continue;
    }

    const linkMatch = line.match(/^-\s+\[([^\]]+)\]\((https?:\/\/[^)]+)\)(?::\s*(.*))?$/);
    if (linkMatch) {
      const [, title, mdUrl, summary = ''] = linkMatch;
      const docPath = mdUrl.replace(/^https?:\/\/[^/]+\//, '').replace(/\.md$/, '');
      docs.push({
        id: `${productLine}:${docPath}`,
        productLine,
        indexFile,
        section,
        subsection,
        title: title.trim(),
        mdUrl: mdUrl.trim(),
        summary: summary.trim(),
      });
    }
  }

  return { productLine, indexFile, guardrails, docs };
}

export function extractGuardrailsFromMarkdown(text) {
  const lines = String(text || '').split(/\r?\n/);
  let inBulletSection = false;
  let inPitfallsTable = false;
  const results = [];
  const seen = new Set();

  const pushUnique = (item) => {
    const clean = trimText(item, 240);
    if (clean.length < 12) return;
    const key = clean.toLowerCase();
    if (!seen.has(key) && results.length < 15) {
      seen.add(key);
      results.push(clean);
    }
  };

  for (const raw of lines) {
    const line = raw.trim();

    // Capture Core Invariants header produced by write-agents-md.
    const invariantMatch = line.match(/^>\s*\*\*Core Invariants:\*\*\s*(.+)$/i);
    if (invariantMatch) {
      pushUnique(`Core Invariants: ${invariantMatch[1].trim()}`);
      continue;
    }

    if (/^#{1,4}\s+/.test(line)) {
      inPitfallsTable = /known pitfalls|pitfalls|gotchas/i.test(line);
      inBulletSection = /guardrail|constraint|warning|electrical|caution|keep|apply|pitfall|gotcha/i.test(line);
      continue;
    }

    if (inPitfallsTable && line.startsWith('|')) {
      const cells = line
        .split(/(?<!\\)\|/)
        .slice(1, -1)
        .map((c) => c.replace(/\\\|/g, '|').trim());
      if (cells.length >= 3) {
        const [symptom, rootCause, practice] = cells;
        const isSeparator = cells.every((c) => /^:?-{2,}:?$/.test(c));
        const isHeader = /^symptom$/i.test(symptom) && /root cause/i.test(rootCause);
        if (!isSeparator && !isHeader && symptom && practice) {
          pushUnique(rootCause ? `${symptom}: ${practice} (cause: ${rootCause})` : `${symptom}: ${practice}`);
        }
      }
      continue;
    }

    if (inBulletSection && /^[-*]\s+/.test(line)) {
      pushUnique(line.replace(/^[-*]\s+/, '').trim());
    }
    if (results.length >= 15) break;
  }

  return results;
}

export function narrowProductsByPath(dirPath, repoProducts = []) {
  const lower = String(dirPath || '').toLowerCase();
  const matched = [];
  for (const [pattern, productId] of PRODUCT_PATH_PATTERNS) {
    if (pattern.test(lower) && !matched.includes(productId)) {
      matched.push(productId);
    }
  }
  return matched.length > 0 ? matched : [...repoProducts];
}

function inferFrameworks(files, fallbackFrameworks) {
  const found = new Set();
  for (const filePath of files) {
    const base = path.posix.basename(filePath).toLowerCase();
    if (base === 'platformio.ini') found.add('platformio');
    else if (base === 'prj.conf' || base.endsWith('.overlay')) found.add('zephyr');
    else if (base.endsWith('.ino')) found.add('arduino');
    else if (base === 'cmakelists.txt' || base === 'sdkconfig.defaults') found.add('esp-idf');
    else if (base.endsWith('.yaml') || base.endsWith('.yml')) {
      if (filePath.toLowerCase().includes('esphome') || (fallbackFrameworks || []).includes('esphome')) {
        found.add('esphome');
      }
    } else if (base.endsWith('.py')) {
      if ((fallbackFrameworks || []).includes('micropython')) found.add('micropython');
      else if ((fallbackFrameworks || []).includes('circuitpython')) found.add('circuitpython');
      else found.add('other');
    }
  }
  if (found.size === 0 && Array.isArray(fallbackFrameworks)) {
    for (const fw of fallbackFrameworks) found.add(fw);
  }
  return Array.from(found);
}

function hasSkipSegment(relPath) {
  return relPath.split('/').some((seg) => SKIP_DIR_SEGMENTS.has(seg));
}

function isProjectMarker(fileName) {
  const lower = fileName.toLowerCase();
  return (
    lower === 'seeed-embedded.json' ||
    lower === 'readme.md' ||
    lower === 'platformio.ini' ||
    lower === 'cmakelists.txt' ||
    lower === 'prj.conf' ||
    lower === 'main.c' ||
    lower === 'main.cpp' ||
    lower.endsWith('.ino') ||
    lower.endsWith('.yaml') ||
    lower.endsWith('.yml') ||
    lower.endsWith('.py')
  );
}

function markerPriority(fileName) {
  const lower = fileName.toLowerCase();
  if (lower === 'seeed-embedded.json') return 10;
  if (lower === 'platformio.ini' || lower === 'prj.conf' || lower === 'cmakelists.txt') return 8;
  if (lower.endsWith('.ino')) return 7;
  if (lower === 'readme.md') return 6;
  if (lower === 'main.c' || lower === 'main.cpp') return 5;
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 4;
  if (lower.endsWith('.py')) return 3;
  return 1;
}

function discoverDemosFromTree(repoEntry, branch, blobPaths) {
  const roots = (repoEntry.exampleRoots || []).map((r) => r.replace(/^\/+|\/+$/g, ''));
  if (roots.length === 0) return [];

  const dirMap = new Map();

  for (const filePath of blobPaths) {
    const matchedRoot = roots.find((root) => filePath === root || filePath.startsWith(`${root}/`));
    if (!matchedRoot) continue;
    const relFromRoot = filePath.slice(matchedRoot.length).replace(/^\/+/, '');
    if (!relFromRoot || hasSkipSegment(relFromRoot)) continue;

    const dir = path.posix.dirname(filePath);
    if (dir === '.' || dir === matchedRoot) continue;

    const depth = path.posix.relative(matchedRoot, dir).split('/').filter(Boolean).length;
    if (depth < 1 || depth > 3) continue;

    const base = path.posix.basename(filePath);
    let bucket = dirMap.get(dir);
    if (!bucket) {
      bucket = { dir, root: matchedRoot, depth, files: [], markers: [], score: 0 };
      dirMap.set(dir, bucket);
    }
    bucket.files.push(filePath);
    if (isProjectMarker(base)) {
      bucket.markers.push(base);
      bucket.score += markerPriority(base);
    }
  }

  const candidates = Array.from(dirMap.values())
    .filter((bucket) => bucket.markers.length > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.depth !== b.depth) return a.depth - b.depth;
      return a.dir.localeCompare(b.dir);
    })
    .slice(0, MAX_DEMOS_PER_REPO);

  return candidates.map((bucket) => {
    const sortedKeyFiles = [...bucket.files]
      .sort((a, b) => markerPriority(path.posix.basename(b)) - markerPriority(path.posix.basename(a)) || a.localeCompare(b))
      .slice(0, MAX_KEY_FILES_PER_DEMO);

    const relName = bucket.dir.split('/').slice(-2).join(' / ');
    const slug = slugify(`${repoEntry.repo.split('/')[1]}-${bucket.dir}`);
    const frameworks = inferFrameworks(sortedKeyFiles, repoEntry.frameworks);
    const hasReadme = bucket.files.some((f) => path.posix.basename(f).toLowerCase() === 'readme.md');
    const hasManifest = bucket.files.some((f) => path.posix.basename(f).toLowerCase() === 'seeed-embedded.json');

    return {
      id: slug,
      repo: repoEntry.repo,
      branch,
      title: relName,
      entryDir: bucket.dir,
      root: bucket.root,
      products: narrowProductsByPath(bucket.dir, repoEntry.products || []),
      frameworks,
      hasReadme,
      hasManifest,
      markerScore: bucket.score,
      keyFiles: sortedKeyFiles,
      githubUrl: `https://github.com/${repoEntry.repo}/tree/${encodeURIComponent(branch)}/${encodeRepoPath(bucket.dir)}`,
      summary: `${repoEntry.repo} example under ${bucket.dir} (${frameworks.join(', ') || 'embedded'})`,
    };
  });
}

function extractSkillTitle(skillPath) {
  const parts = skillPath.split('/');
  const idx = parts.lastIndexOf('SKILL.md');
  return idx > 0 ? parts[idx - 1] : skillPath;
}

async function discoverReposByTopic(discovery, existingRepoSet, token) {
  const topic = discovery?.topic;
  const orgs = Array.isArray(discovery?.githubOrgs) ? discovery.githubOrgs : [];
  if (!topic || orgs.length === 0) return [];

  const discovered = [];
  const seen = new Set(existingRepoSet);

  for (const org of orgs) {
    const q = encodeURIComponent(`org:${org} topic:${topic}`);
    const url = `https://api.github.com/search/repositories?q=${q}&per_page=100`;
    try {
      const result = await fetchJson(url, token);
      for (const item of result.items || []) {
        if (!item?.full_name || item.archived) continue;
        const key = item.full_name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        discovered.push({
          repo: item.full_name,
          branch: item.default_branch || 'main',
          role: 'discovered-repo',
          products: [],
          frameworks: [],
          exampleRoots: ['examples', 'projects', 'docs'],
          discoveredByTopic: topic,
        });
      }
    } catch (err) {
      console.error(`[sync] Warning: topic discovery failed for org:${org} topic:${topic}: ${err.message}`);
    }
  }

  return discovered;
}

async function syncRepo(repoEntry, token) {
  const meta = await fetchJson(`https://api.github.com/repos/${repoEntry.repo}`, token);
  const branch = meta.default_branch || repoEntry.branch || 'main';
  const treeRes = await fetchJson(
    `https://api.github.com/repos/${repoEntry.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    token,
  );

  const blobPaths = Array.isArray(treeRes.tree)
    ? treeRes.tree.filter((item) => item.type === 'blob' && item.path).map((item) => item.path)
    : [];
  const blobSet = new Set(blobPaths);

  const findExactOrInsensitive = (target) => {
    if (blobSet.has(target)) return target;
    const lower = target.toLowerCase();
    return blobPaths.find((p) => p.toLowerCase() === lower) || null;
  };

  let manifest = null;
  if (blobSet.has('seeed-embedded.json')) {
    try {
      manifest = JSON.parse(await fetchRawRepoFile(repoEntry.repo, branch, 'seeed-embedded.json', token));
    } catch {
      manifest = null;
    }
  }

  const effectiveProducts =
    Array.isArray(repoEntry.products) && repoEntry.products.length > 0
      ? repoEntry.products
      : Array.isArray(manifest?.products)
        ? manifest.products
        : [];
  const effectiveFrameworks =
    Array.isArray(repoEntry.frameworks) && repoEntry.frameworks.length > 0
      ? repoEntry.frameworks
      : Array.isArray(manifest?.frameworks)
        ? manifest.frameworks
        : [];
  const effectiveEntry = {
    ...repoEntry,
    products: effectiveProducts,
    frameworks: effectiveFrameworks,
  };

  let readmeExcerpt = '';
  const readmePath = findExactOrInsensitive('README.md');
  if (readmePath) {
    try {
      readmeExcerpt = trimText(
        await fetchRawRepoFile(repoEntry.repo, branch, readmePath, token),
        MAX_README_CHARS,
      );
    } catch {
      readmeExcerpt = '';
    }
  }

  let agentsFile = null;
  let agentsExcerpt = '';
  const agentsPath = findExactOrInsensitive('AGENTS.md') || findExactOrInsensitive('CLAUDE.md');
  if (agentsPath) {
    agentsFile = agentsPath;
    try {
      agentsExcerpt = trimText(
        await fetchRawRepoFile(repoEntry.repo, branch, agentsPath, token),
        MAX_AGENTS_CHARS,
      );
    } catch {
      agentsExcerpt = '';
    }
  }

  const skillFiles = blobPaths
    .filter((p) => /(?:^|\/)\.?(?:agents|claude)\/skills\/.+\/SKILL\.md$/i.test(p))
    .map((p) => ({ name: extractSkillTitle(p), path: p }));

  const detectedMetadataFiles = ['projects.yaml', 'library.json', 'platform.json', 'package.json'].filter((f) =>
    blobSet.has(f),
  );

  const guardrails = [];
  if (manifest && Array.isArray(manifest.guardrails)) {
    for (const g of manifest.guardrails) guardrails.push(String(g));
  }
  if (agentsExcerpt) {
    for (const g of extractGuardrailsFromMarkdown(agentsExcerpt)) {
      if (!guardrails.includes(g)) guardrails.push(g);
    }
  }

  const manifestScope = manifest ? manifest.scope || 'single-project' : null;
  const manifestDebug =
    manifest && manifest.debug && typeof manifest.debug === 'object' && !Array.isArray(manifest.debug)
      ? manifest.debug
      : null;
  let demos = [];

  if (manifest && manifestScope === 'single-project') {
    const entryDir = manifest.entryDir || '.';
    const singleEntry = {
      id: manifest.id || slugify(repoEntry.repo.split('/')[1]),
      repo: repoEntry.repo,
      branch,
      title: manifest.title || repoEntry.repo.split('/')[1],
      entryDir,
      root: entryDir === '.' ? '.' : entryDir.split('/')[0],
      products: effectiveProducts,
      frameworks: effectiveFrameworks,
      hasReadme: Boolean(readmePath),
      hasManifest: true,
      markerScore: 100,
      keyFiles: Array.isArray(manifest.keyFiles) ? manifest.keyFiles.slice(0, MAX_KEY_FILES_PER_DEMO) : [],
      githubUrl:
        entryDir === '.'
          ? `https://github.com/${repoEntry.repo}/tree/${encodeURIComponent(branch)}`
          : `https://github.com/${repoEntry.repo}/tree/${encodeURIComponent(branch)}/${encodeRepoPath(entryDir)}`,
      summary: manifest.summary || meta.description || `${repoEntry.repo} project`,
    };
    if (manifestDebug) singleEntry.debug = manifestDebug;
    demos = [singleEntry];
  } else {
    demos = discoverDemosFromTree(effectiveEntry, branch, blobPaths);
    if (manifest && manifest.entryDir) {
      const manifestEntry = {
        id: manifest.id || slugify(`${repoEntry.repo.split('/')[1]}-${manifest.entryDir}`),
        repo: repoEntry.repo,
        branch,
        title: manifest.title || manifest.entryDir,
        entryDir: manifest.entryDir,
        root: manifest.entryDir.split('/')[0] || manifest.entryDir,
        products: effectiveProducts,
        frameworks: effectiveFrameworks,
        hasReadme: Boolean(readmePath),
        hasManifest: true,
        markerScore: 100,
        keyFiles: Array.isArray(manifest.keyFiles) ? manifest.keyFiles.slice(0, MAX_KEY_FILES_PER_DEMO) : [],
        githubUrl: `https://github.com/${repoEntry.repo}/tree/${encodeURIComponent(branch)}/${encodeRepoPath(manifest.entryDir)}`,
        summary: manifest.summary || `${repoEntry.repo} manifest project under ${manifest.entryDir}`,
      };
      if (manifestDebug) manifestEntry.debug = manifestDebug;
      const existingIdx = demos.findIndex((d) => d.entryDir === manifestEntry.entryDir);
      if (existingIdx >= 0) demos[existingIdx] = manifestEntry;
      else demos.unshift(manifestEntry);
    }
  }

  const record = {
    repo: repoEntry.repo,
    branch,
    role: repoEntry.role || 'demo',
    description: meta.description || '',
    topics: Array.isArray(meta.topics) ? meta.topics : [],
    stars: meta.stargazers_count || 0,
    updatedAt: meta.pushed_at || meta.updated_at || null,
    url: meta.html_url || `https://github.com/${repoEntry.repo}`,
    products: effectiveProducts,
    frameworks: effectiveFrameworks,
    exampleRoots: repoEntry.exampleRoots || [],
    blobCount: blobPaths.length,
    treeTruncated: Boolean(treeRes.truncated),
    readmePath,
    readmeExcerpt,
    agentsFile,
    agentsExcerpt,
    skills: skillFiles,
    metadataFiles: detectedMetadataFiles,
    hasManifest: Boolean(manifest),
    manifest,
    guardrails,
    demoCount: demos.length,
  };

  return { record, demos };
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let index = 0;

  async function next() {
    while (index < items.length) {
      const current = index;
      index += 1;
      results[current] = await worker(items[current], current);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => next()));
  return results;
}

function stableComparablePayload(payload) {
  return JSON.stringify({
    schemaVersion: payload.schemaVersion,
    stats: payload.stats,
    wiki: {
      baseUrl: payload.wiki.baseUrl,
      subIndexes: payload.wiki.subIndexes,
      guardrails: payload.wiki.guardrails,
      docs: payload.wiki.docs,
    },
    repos: payload.repos,
    demos: payload.demos,
  });
}

async function main() {
  const validateOnly = process.argv.includes('--validate-only');
  const skipDiscovery = process.argv.includes('--no-discover');
  let sources;
  let schema;

  try {
    sources = readJson(SOURCES_PATH);
    schema = readJson(SCHEMA_PATH);
  } catch (err) {
    console.error(`[sync] Failed to read JSON configuration: ${err.message}`);
    process.exit(1);
  }

  const errors = [...validateSources(sources), ...validateSchema(schema)];
  if (errors.length > 0) {
    console.error('[sync] Validation failed:');
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }

  if (validateOnly) {
    const wikiStatus = inspectLocalWikiIndexes(sources.wiki);
    console.log(
      JSON.stringify(
        {
          mode: 'validate-only',
          wikiRootIndexFound: wikiStatus.rootIndexFound,
          wikiSubIndexesFound: wikiStatus.subIndexesFound,
          wikiSubIndexesMissing: wikiStatus.subIndexesMissing,
          registeredRepos: sources.repos.length,
          discoveryOrgs: sources.discovery.githubOrgs.length,
          discoveryTopic: sources.discovery.topic,
        },
        null,
        2,
      ),
    );
    return;
  }

  const existingIndex = fs.existsSync(OUTPUT_PATH) ? readJson(OUTPUT_PATH) : null;
  const wikiGuardrails = {};
  const wikiDocs = [];
  const wikiSourcesUsed = {};

  for (const fileName of sources.wiki.subIndexes) {
    const { source, parsed } = await loadWikiSubIndex(sources.wiki, fileName, existingIndex);
    wikiSourcesUsed[fileName] = source;
    wikiGuardrails[parsed.productLine] = parsed.guardrails;
    wikiDocs.push(...parsed.docs);
  }

  const token = getGitHubToken();
  const explicitRepoSet = new Set(sources.repos.map((entry) => entry.repo.toLowerCase()));
  const discoveredRepos = skipDiscovery
    ? []
    : await discoverReposByTopic(sources.discovery, explicitRepoSet, token);
  const targetRepos = [...sources.repos, ...discoveredRepos];

  const syncErrors = [];
  const syncedRepos = [];
  const allDemos = [];

  await runWithConcurrency(targetRepos, REPO_CONCURRENCY, async (repoEntry) => {
    try {
      const { record, demos } = await syncRepo(repoEntry, token);
      syncedRepos.push(record);
      allDemos.push(...demos);
    } catch (err) {
      syncErrors.push({ repo: repoEntry.repo, error: err.message });
    }
  });

  syncedRepos.sort((a, b) => a.repo.localeCompare(b.repo));
  allDemos.sort((a, b) => a.repo.localeCompare(b.repo) || a.entryDir.localeCompare(b.entryDir));

  const wikiGuardrailCount = Object.values(wikiGuardrails).reduce((acc, list) => acc + list.length, 0);
  const nextPayload = {
    schemaVersion: '1.0',
    generatedAt: new Date().toISOString(),
    stats: {
      wikiDocs: wikiDocs.length,
      wikiGuardrails: wikiGuardrailCount,
      reposIndexed: syncedRepos.length,
      reposFailed: syncErrors.length,
      discoveredRepos: discoveredRepos.length,
      demosDiscovered: allDemos.length,
      skillsDiscovered: syncedRepos.reduce((acc, r) => acc + r.skills.length, 0),
    },
    wiki: {
      baseUrl: sources.wiki.baseUrl,
      subIndexes: sources.wiki.subIndexes,
      sourcesUsed: wikiSourcesUsed,
      guardrails: wikiGuardrails,
      docs: wikiDocs,
    },
    repos: syncedRepos,
    demos: allDemos,
  };

  let changed = true;
  if (existingIndex && stableComparablePayload(existingIndex) === stableComparablePayload(nextPayload)) {
    nextPayload.generatedAt = existingIndex.generatedAt;
    changed = false;
  }

  let indexBytes = 0;
  if (changed) {
    fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
    const serialized = `${JSON.stringify(nextPayload, null, 2)}\n`;
    fs.writeFileSync(OUTPUT_PATH, serialized, 'utf8');
    indexBytes = Buffer.byteLength(serialized, 'utf8');
  } else {
    indexBytes = fs.statSync(OUTPUT_PATH).size;
  }

  console.log(
    JSON.stringify(
      {
        mode: 'sync',
        outputPath: 'data/index.json',
        changed,
        indexBytes,
        usedGitHubAuth: Boolean(token),
        wikiSourcesUsed,
        ...nextPayload.stats,
        errors: syncErrors,
      },
      null,
      2,
    ),
  );

  if (syncErrors.length > 0) {
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(`[sync] Unexpected failure: ${err.message}`);
    process.exit(1);
  });
}
