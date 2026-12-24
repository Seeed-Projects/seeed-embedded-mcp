import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const SOURCES_PATH = path.join(ROOT_DIR, 'registry', 'sources.json');
export const INDEX_PATH = path.join(ROOT_DIR, 'data', 'index.json');

const DEFAULT_MAX_CHARS = 12000;
const HARD_MAX_CHARS = 40000;
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'how', 'use', 'on', 'in', 'to', 'of', 'a', 'an']);

function encodeRepoPath(filePath) {
  return String(filePath)
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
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

export function tokenize(query) {
  const raw = String(query || '').toLowerCase().trim();
  if (!raw) return [];
  const parts = raw
    .split(/[^a-z0-9\u4e00-\u9fa5._-]+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0 && !STOP_WORDS.has(token));

  const expanded = new Set();
  for (const part of parts) {
    expanded.add(part);
    if (part.includes('-')) {
      expanded.add(part.replace(/-/g, ''));
      for (const sub of part.split('-')) {
        if (sub.length >= 2 && !STOP_WORDS.has(sub)) expanded.add(sub);
      }
    }
  }
  return Array.from(expanded);
}

function scoreField(text, normalizedQuery, tokens, weight) {
  const value = String(text || '').toLowerCase();
  if (!value) return 0;
  let score = 0;
  if (normalizedQuery && value.includes(normalizedQuery)) {
    score += weight * 3;
  }
  for (const token of tokens) {
    if (value.includes(token)) {
      score += weight;
    }
  }
  return score;
}

function clampLimit(limit, fallback = 10, max = 30) {
  const n = Number(limit);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.floor(n), max);
}

function clampMaxChars(maxChars) {
  const n = Number(maxChars);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_CHARS;
  return Math.min(Math.floor(n), HARD_MAX_CHARS);
}

function truncateContent(text, maxChars) {
  const content = String(text || '');
  if (content.length <= maxChars) {
    return { content, truncated: false, totalChars: content.length };
  }
  return {
    content: `${content.slice(0, maxChars)}\n\n[truncated: showing ${maxChars} of ${content.length} chars]`,
    truncated: true,
    totalChars: content.length,
  };
}

export function loadStore({ sourcesPath = SOURCES_PATH, indexPath = INDEX_PATH } = {}) {
  const sources = JSON.parse(fs.readFileSync(sourcesPath, 'utf8'));
  const index = fs.existsSync(indexPath)
    ? JSON.parse(fs.readFileSync(indexPath, 'utf8'))
    : null;
  const repoMap = new Map();
  const indexedRepoMap = new Map();

  for (const r of sources.repos || []) {
    repoMap.set(r.repo.toLowerCase(), r);
  }
  for (const r of index?.repos || []) {
    indexedRepoMap.set(r.repo.toLowerCase(), r);
  }

  const wikiBaseUrl = sources.wiki?.baseUrl || 'https://wiki.seeedstudio.com';
  const wikiOrigin = new URL(wikiBaseUrl).origin;
  const wikiBuildDir = sources.wiki?.localBuildDir
    ? path.resolve(ROOT_DIR, sources.wiki.localBuildDir)
    : null;

  function ensureIndex() {
    if (!index) {
      throw new Error('data/index.json is missing. Run `npm run sync` first.');
    }
    return index;
  }

  function searchDocs({ query, productLine, limit } = {}) {
    const idx = ensureIndex();
    const maxResults = clampLimit(limit, 5, 20);
    const normalizedQuery = String(query || '').toLowerCase().trim();
    const tokens = tokenize(query);
    const lineFilter = productLine ? String(productLine).toLowerCase().trim() : '';

    const ranked = [];
    for (const doc of idx.wiki.docs || []) {
      if (lineFilter && doc.productLine.toLowerCase() !== lineFilter) continue;
      let score =
        scoreField(doc.title, normalizedQuery, tokens, 6) +
        scoreField(doc.summary, normalizedQuery, tokens, 3) +
        scoreField(doc.section, normalizedQuery, tokens, 2) +
        scoreField(doc.subsection, normalizedQuery, tokens, 2) +
        scoreField(doc.mdUrl, normalizedQuery, tokens, 2);

      if (!normalizedQuery) score = 1;
      if (score > 0) ranked.push({ score, doc });
    }

    ranked.sort((a, b) => b.score - a.score || a.doc.title.localeCompare(b.doc.title));
    return {
      query: query || '',
      productLine: lineFilter || null,
      totalMatches: ranked.length,
      results: ranked.slice(0, maxResults).map(({ score, doc }) => ({
        title: doc.title,
        productLine: doc.productLine,
        section: doc.section,
        subsection: doc.subsection || undefined,
        mdUrl: doc.mdUrl,
        summary: doc.summary,
        score,
      })),
    };
  }

  function getGuardrails({ query, productLine } = {}) {
    const idx = ensureIndex();
    const normalizedQuery = String(query || '').toLowerCase().trim();
    const tokens = tokenize(query);
    const lineFilter = productLine ? String(productLine).toLowerCase().trim() : '';

    const wikiMatches = [];
    for (const [line, items] of Object.entries(idx.wiki.guardrails || {})) {
      if (lineFilter && line.toLowerCase() !== lineFilter) continue;
      for (const text of items) {
        const score = normalizedQuery
          ? scoreField(text, normalizedQuery, tokens, 4) + scoreField(line, normalizedQuery, tokens, 1)
          : 1;
        if (score > 0) wikiMatches.push({ productLine: line, text, score });
      }
    }
    wikiMatches.sort((a, b) => b.score - a.score);

    const repoMatches = [];
    for (const repo of idx.repos || []) {
      const haystack = [
        repo.repo,
        repo.description,
        (repo.products || []).join(' '),
        repo.agentsExcerpt || '',
        (repo.guardrails || []).join('\n'),
      ].join('\n');

      const score = normalizedQuery ? scoreField(haystack, normalizedQuery, tokens, 3) : 0;
      const hasGuidance = (repo.guardrails && repo.guardrails.length > 0) || Boolean(repo.agentsFile);
      if (hasGuidance && (!normalizedQuery || score > 0)) {
        repoMatches.push({
          repo: repo.repo,
          products: repo.products,
          agentsFile: repo.agentsFile,
          guardrails: repo.guardrails || [],
          agentsExcerpt: repo.agentsExcerpt ? repo.agentsExcerpt.slice(0, 1200) : '',
          score,
        });
      }
    }
    repoMatches.sort((a, b) => b.score - a.score);

    return {
      query: query || '',
      productLine: lineFilter || null,
      wikiGuardrails: wikiMatches.slice(0, 15).map(({ productLine: line, text }) => ({ productLine: line, text })),
      repoGuidance: repoMatches.slice(0, 8).map(({ score: _score, ...rest }) => rest),
    };
  }

  function searchDemos({ query, product, framework, repo, limit } = {}) {
    const idx = ensureIndex();
    const maxResults = clampLimit(limit, 5, 20);
    const normalizedQuery = String(query || '').toLowerCase().trim();
    const tokens = tokenize(query);
    const productFilter = product ? String(product).toLowerCase().trim() : '';
    const frameworkFilter = framework ? String(framework).toLowerCase().trim() : '';
    const repoFilter = repo ? String(repo).toLowerCase().trim() : '';

    const ranked = [];
    for (const demo of idx.demos || []) {
      if (repoFilter && !demo.repo.toLowerCase().includes(repoFilter)) continue;
      if (
        productFilter &&
        !(demo.products || []).some((p) => p.toLowerCase().includes(productFilter)) &&
        !demo.entryDir.toLowerCase().includes(productFilter)
      ) {
        continue;
      }
      if (
        frameworkFilter &&
        !(demo.frameworks || []).some((f) => f.toLowerCase() === frameworkFilter)
      ) {
        continue;
      }

      let score =
        scoreField(demo.entryDir, normalizedQuery, tokens, 6) +
        scoreField(demo.title, normalizedQuery, tokens, 5) +
        scoreField((demo.products || []).join(' '), normalizedQuery, tokens, 4) +
        scoreField(demo.repo, normalizedQuery, tokens, 3) +
        scoreField((demo.keyFiles || []).join(' '), normalizedQuery, tokens, 2) +
        scoreField(demo.summary, normalizedQuery, tokens, 2);

      if (!normalizedQuery) score = demo.markerScore || 1;
      if (score > 0) {
        // Favor demos with README/manifest/build markers when text scores tie.
        ranked.push({ score: score + (demo.hasManifest ? 5 : 0) + (demo.hasReadme ? 2 : 0), demo });
      }
    }

    ranked.sort((a, b) => b.score - a.score || a.demo.repo.localeCompare(b.demo.repo) || a.demo.entryDir.localeCompare(b.demo.entryDir));
    return {
      query: query || '',
      filters: {
        product: productFilter || null,
        framework: frameworkFilter || null,
        repo: repoFilter || null,
      },
      totalMatches: ranked.length,
      results: ranked.slice(0, maxResults).map(({ score, demo }) => ({
        repo: demo.repo,
        branch: demo.branch,
        title: demo.title,
        entryDir: demo.entryDir,
        products: demo.products,
        frameworks: demo.frameworks,
        hasReadme: demo.hasReadme,
        hasManifest: demo.hasManifest,
        keyFiles: demo.keyFiles,
        githubUrl: demo.githubUrl,
        score,
      })),
    };
  }

  function getRepoOverview({ repo } = {}) {
    const idx = ensureIndex();
    const target = String(repo || '').toLowerCase().trim();
    if (!target) {
      return {
        totalRepos: idx.repos.length,
        repos: idx.repos.map((r) => ({
          repo: r.repo,
          branch: r.branch,
          role: r.role,
          products: r.products,
          frameworks: r.frameworks,
          demoCount: r.demoCount,
          agentsFile: r.agentsFile,
          skills: r.skills,
          url: r.url,
        })),
      };
    }

    const found =
      indexedRepoMap.get(target) ||
      (idx.repos || []).find((r) => r.repo.toLowerCase().endsWith(`/${target}`) || r.repo.toLowerCase().includes(target));

    if (!found) {
      throw new Error(`Repository not found in registry: ${repo}`);
    }

    const sampleDemos = (idx.demos || [])
      .filter((d) => d.repo === found.repo)
      .slice(0, 20)
      .map((d) => ({ entryDir: d.entryDir, frameworks: d.frameworks, keyFiles: d.keyFiles, githubUrl: d.githubUrl }));

    return {
      ...found,
      sampleDemos,
    };
  }

  function resolveWikiLocalPath(parsedUrl) {
    if (!wikiBuildDir || !fs.existsSync(wikiBuildDir)) return null;
    let relPath;
    try {
      relPath = decodeURIComponent(parsedUrl.pathname).replace(/^\/+/, '');
    } catch {
      return null;
    }
    if (!relPath || relPath.includes('\0')) return null;
    const candidate = path.resolve(wikiBuildDir, relPath);
    if (!candidate.startsWith(`${wikiBuildDir}${path.sep}`)) {
      return null;
    }
    return fs.existsSync(candidate) && fs.statSync(candidate).isFile() ? candidate : null;
  }

  async function fetchFile({ url, repo, filePath, maxChars } = {}) {
    const limit = clampMaxChars(maxChars);

    if (url) {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error(`Invalid URL: ${url}`);
      }
      if (parsed.origin !== wikiOrigin) {
        throw new Error(`URL origin is not allowlisted: ${parsed.origin}`);
      }
      const isAllowedWikiFile =
        /\.md$/i.test(parsed.pathname) || /^\/llms(?:-[a-z0-9-]+)?\.txt$/i.test(parsed.pathname);
      if (!isAllowedWikiFile) {
        throw new Error(`Only Wiki .md and llms*.txt files are allowed: ${parsed.pathname}`);
      }

      const localPath = resolveWikiLocalPath(parsed);
      if (localPath) {
        const text = fs.readFileSync(localPath, 'utf8');
        return {
          source: 'local-wiki-build',
          url: parsed.toString(),
          ...truncateContent(text, limit),
        };
      }

      const res = await fetch(parsed.toString(), {
        headers: { 'User-Agent': 'seeed-embedded-mcp/0.1' },
      });
      if (!res.ok) {
        throw new Error(`Failed to fetch ${parsed.toString()}: HTTP ${res.status}`);
      }
      return {
        source: 'remote-wiki',
        url: parsed.toString(),
        ...truncateContent(await res.text(), limit),
      };
    }

    if (!repo || !filePath) {
      throw new Error('Provide either `url` (allowlisted Wiki .md / llms*.txt) or both `repo` and `filePath`.');
    }

    const repoKey = String(repo).toLowerCase().trim();
    const regEntry = repoMap.get(repoKey);
    const indexedRepo = indexedRepoMap.get(repoKey);
    const allowedRepo = regEntry || indexedRepo;
    if (!allowedRepo) {
      throw new Error(`Repository is not allowlisted in registry or index: ${repo}`);
    }

    const cleanPath = String(filePath).replace(/\\/g, '/').trim();
    if (
      !cleanPath ||
      cleanPath.startsWith('/') ||
      cleanPath.includes('\0') ||
      cleanPath.split('/').some((seg) => seg === '..' || seg === '')
    ) {
      throw new Error(`Invalid relative filePath: ${filePath}`);
    }

    const canonicalRepo = allowedRepo.repo;
    const branch = indexedRepo?.branch || regEntry?.branch || 'main';
    const rawUrl = `https://raw.githubusercontent.com/${canonicalRepo}/${encodeURIComponent(branch)}/${encodeRepoPath(cleanPath)}`;
    const token = getGitHubToken();
    const headers = { 'User-Agent': 'seeed-embedded-mcp/0.1' };
    if (token) headers.Authorization = `Bearer ${token}`;

    const res = await fetch(rawUrl, { headers });
    if (!res.ok) {
      throw new Error(`Failed to fetch ${canonicalRepo}/${cleanPath}: HTTP ${res.status}`);
    }

    return {
      source: 'github-raw',
      repo: canonicalRepo,
      branch,
      filePath: cleanPath,
      githubUrl: `https://github.com/${canonicalRepo}/blob/${encodeURIComponent(branch)}/${encodeRepoPath(cleanPath)}`,
      ...truncateContent(await res.text(), limit),
    };
  }

  return {
    sources,
    index,
    searchDocs,
    getGuardrails,
    searchDemos,
    getRepoOverview,
    fetchFile,
  };
}
