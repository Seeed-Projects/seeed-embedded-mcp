#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ALLOWED_FRAMEWORKS = new Set([
  'arduino',
  'esp-idf',
  'esphome',
  'platformio',
  'micropython',
  'circuitpython',
  'zephyr',
  'other',
]);
const ALLOWED_KEYS = new Set([
  'schemaVersion',
  'scope',
  'id',
  'title',
  'summary',
  'products',
  'frameworks',
  'entryDir',
  'buildCommand',
  'flashCommand',
  'fqbn',
  'wikiUrl',
  'guardrails',
  'keyFiles',
  'tags',
]);
const REQUIRED_KEYS = ['schemaVersion', 'id', 'title', 'summary', 'products', 'frameworks'];

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isSafeRelativePath(value) {
  if (!isNonEmptyString(value)) return false;
  const normalized = value.replace(/\\/g, '/').trim();
  if (normalized.startsWith('/') || normalized.includes('\0')) return false;
  const segments = normalized.split('/');
  return segments.every((seg) => seg !== '' && seg !== '..');
}

function hasUniqueItems(list) {
  return new Set(list).size === list.length;
}

export function validateManifestObject(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return ['Manifest must be a JSON object'];
  }

  for (const key of Object.keys(manifest)) {
    if (!ALLOWED_KEYS.has(key)) {
      errors.push(`Unknown property "${key}"`);
    }
  }

  for (const key of REQUIRED_KEYS) {
    if (!(key in manifest)) {
      errors.push(`Missing required property "${key}"`);
    }
  }

  if ('schemaVersion' in manifest && manifest.schemaVersion !== '1.0') {
    errors.push('schemaVersion must be "1.0"');
  }

  if ('scope' in manifest && manifest.scope !== 'single-project' && manifest.scope !== 'collection') {
    errors.push('scope must be "single-project" or "collection"');
  }

  if ('id' in manifest && (typeof manifest.id !== 'string' || !SLUG_RE.test(manifest.id))) {
    errors.push('id must match lowercase kebab-case slug pattern');
  }

  if ('title' in manifest && !isNonEmptyString(manifest.title)) {
    errors.push('title must be a non-empty string');
  }

  if ('summary' in manifest && !isNonEmptyString(manifest.summary)) {
    errors.push('summary must be a non-empty string');
  }

  if ('products' in manifest) {
    if (!Array.isArray(manifest.products) || manifest.products.length === 0) {
      errors.push('products must be a non-empty array');
    } else {
      for (const product of manifest.products) {
        if (typeof product !== 'string' || !SLUG_RE.test(product)) {
          errors.push(`Invalid product ID "${product}"; use lowercase kebab-case`);
        }
      }
      if (!hasUniqueItems(manifest.products)) {
        errors.push('products entries must be unique');
      }
    }
  }

  if ('frameworks' in manifest) {
    if (!Array.isArray(manifest.frameworks) || manifest.frameworks.length === 0) {
      errors.push('frameworks must be a non-empty array');
    } else {
      for (const fw of manifest.frameworks) {
        if (!ALLOWED_FRAMEWORKS.has(fw)) {
          errors.push(`Unsupported framework "${fw}"`);
        }
      }
      if (!hasUniqueItems(manifest.frameworks)) {
        errors.push('frameworks entries must be unique');
      }
    }
  }

  if ('entryDir' in manifest && !isSafeRelativePath(manifest.entryDir)) {
    errors.push('entryDir must be a safe relative path without leading slash or ".."');
  }

  for (const strKey of ['buildCommand', 'flashCommand', 'fqbn']) {
    if (strKey in manifest && !isNonEmptyString(manifest[strKey])) {
      errors.push(`${strKey} must be a non-empty string`);
    }
  }

  if ('wikiUrl' in manifest) {
    try {
      const parsed = new URL(manifest.wikiUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.push('wikiUrl must use http:// or https://');
      }
    } catch {
      errors.push(`Invalid wikiUrl "${manifest.wikiUrl}"`);
    }
  }

  if ('guardrails' in manifest) {
    if (!Array.isArray(manifest.guardrails) || manifest.guardrails.some((g) => !isNonEmptyString(g))) {
      errors.push('guardrails must be an array of non-empty strings');
    }
  }

  if ('keyFiles' in manifest) {
    if (!Array.isArray(manifest.keyFiles) || manifest.keyFiles.some((f) => !isSafeRelativePath(f))) {
      errors.push('keyFiles must be an array of safe relative paths without leading slash or ".."');
    } else if (!hasUniqueItems(manifest.keyFiles)) {
      errors.push('keyFiles entries must be unique');
    }
  }

  if ('tags' in manifest) {
    if (!Array.isArray(manifest.tags) || manifest.tags.some((t) => !isNonEmptyString(t))) {
      errors.push('tags must be an array of non-empty strings');
    } else if (!hasUniqueItems(manifest.tags)) {
      errors.push('tags entries must be unique');
    }
  }

  return errors;
}

function runCli() {
  const targetArg = process.argv[2];
  if (!targetArg) {
    console.error('Usage: node ./scripts/validate-manifest.mjs <path-to-seeed-embedded.json>');
    process.exit(1);
  }

  const targetPath = path.resolve(process.cwd(), targetArg);
  if (!fs.existsSync(targetPath)) {
    console.error(JSON.stringify({ valid: false, path: targetArg, errors: [`File not found: ${targetArg}`] }, null, 2));
    process.exit(1);
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
  } catch (err) {
    console.error(JSON.stringify({ valid: false, path: targetArg, errors: [`Invalid JSON: ${err.message}`] }, null, 2));
    process.exit(1);
  }

  const errors = validateManifestObject(parsed);
  if (errors.length > 0) {
    console.error(JSON.stringify({ valid: false, path: targetArg, errors }, null, 2));
    process.exit(1);
  }

  console.log(
    JSON.stringify(
      {
        valid: true,
        path: targetArg,
        id: parsed.id,
        products: parsed.products,
        frameworks: parsed.frameworks,
      },
      null,
      2,
    ),
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli();
}
