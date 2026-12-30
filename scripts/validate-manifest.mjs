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
  'debug',
]);
const ALLOWED_DEBUG_KEYS = new Set([
  'serialBaud',
  'readyPattern',
  'bootTimeoutSec',
  'uartRole',
  'enterBootloader',
  'preflightChecks',
  'simCommand',
]);
const ALLOWED_UART_ROLES = new Set([
  'usb-cdc',
  'ch340-serial1',
  'uart0',
  'debug-mate',
  'swd-rtt',
  'other',
]);
const ALLOWED_PREFLIGHT_TYPES = new Set([
  'require_flag',
  'forbid_include',
  'require_include',
  'forbid_pattern',
  'require_pattern',
]);
const ALLOWED_PREFLIGHT_KEYS = new Set(['type', 'value', 'reason']);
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

  if ('debug' in manifest) {
    const dbg = manifest.debug;
    if (!dbg || typeof dbg !== 'object' || Array.isArray(dbg)) {
      errors.push('debug must be a JSON object');
    } else {
      for (const key of Object.keys(dbg)) {
        if (!ALLOWED_DEBUG_KEYS.has(key)) {
          errors.push(`Unknown debug property "${key}"`);
        }
      }
      if ('serialBaud' in dbg) {
        if (!Number.isInteger(dbg.serialBaud) || dbg.serialBaud < 300 || dbg.serialBaud > 4000000) {
          errors.push('debug.serialBaud must be an integer between 300 and 4000000');
        }
      }
      if ('bootTimeoutSec' in dbg) {
        if (!Number.isInteger(dbg.bootTimeoutSec) || dbg.bootTimeoutSec < 1 || dbg.bootTimeoutSec > 120) {
          errors.push('debug.bootTimeoutSec must be an integer between 1 and 120');
        }
      }
      if ('readyPattern' in dbg) {
        if (!isNonEmptyString(dbg.readyPattern)) {
          errors.push('debug.readyPattern must be a non-empty string');
        } else {
          try {
            new RegExp(dbg.readyPattern);
          } catch {
            errors.push(`debug.readyPattern is not a valid regex: "${dbg.readyPattern}"`);
          }
        }
      }
      if ('uartRole' in dbg && !ALLOWED_UART_ROLES.has(dbg.uartRole)) {
        errors.push(`Unsupported debug.uartRole "${dbg.uartRole}"`);
      }
      for (const strKey of ['enterBootloader', 'simCommand']) {
        if (strKey in dbg && !isNonEmptyString(dbg[strKey])) {
          errors.push(`debug.${strKey} must be a non-empty string`);
        }
      }
      if ('preflightChecks' in dbg) {
        if (!Array.isArray(dbg.preflightChecks)) {
          errors.push('debug.preflightChecks must be an array');
        } else {
          dbg.preflightChecks.forEach((check, idx) => {
            if (!check || typeof check !== 'object' || Array.isArray(check)) {
              errors.push(`debug.preflightChecks[${idx}] must be an object`);
              return;
            }
            for (const key of Object.keys(check)) {
              if (!ALLOWED_PREFLIGHT_KEYS.has(key)) {
                errors.push(`Unknown debug.preflightChecks[${idx}] property "${key}"`);
              }
            }
            if (!ALLOWED_PREFLIGHT_TYPES.has(check.type)) {
              errors.push(`Unsupported debug.preflightChecks[${idx}].type "${check.type}"`);
            }
            if (!isNonEmptyString(check.value)) {
              errors.push(`debug.preflightChecks[${idx}].value must be a non-empty string`);
            } else if (typeof check.type === 'string' && check.type.endsWith('_pattern')) {
              try {
                new RegExp(check.value);
              } catch {
                errors.push(`debug.preflightChecks[${idx}].value is not a valid regex: "${check.value}"`);
              }
            }
            if (!isNonEmptyString(check.reason)) {
              errors.push(`debug.preflightChecks[${idx}].reason must be a non-empty string`);
            }
          });
        }
      }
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
