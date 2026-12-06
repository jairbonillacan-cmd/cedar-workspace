import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_VAPID_SUBJECT = 'mailto:notifications@cedar.local';
const DEFAULT_TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA';
const ENV_LINE_REGEX = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=)(.*)$/;

function padTo32Bytes(buffer) {
  if (buffer.length === 32) {
    return buffer;
  }
  if (buffer.length > 32) {
    return buffer.subarray(buffer.length - 32);
  }
  const padded = Buffer.alloc(32);
  buffer.copy(padded, 32 - buffer.length);
  return padded;
}

export function generateVapidKeyPair() {
  const { privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const jwk = privateKey.export({ format: 'jwk' });
  if (!jwk.x || !jwk.y || !jwk.d) {
    throw new Error('Failed to export P-256 JWK key components.');
  }

  const xBytes = padTo32Bytes(Buffer.from(jwk.x, 'base64url'));
  const yBytes = padTo32Bytes(Buffer.from(jwk.y, 'base64url'));
  const dBytes = padTo32Bytes(Buffer.from(jwk.d, 'base64url'));

  const uncompressedPublicKey = Buffer.concat([Buffer.from([0x04]), xBytes, yBytes]);
  return {
    publicKey: uncompressedPublicKey.toString('base64url'),
    privateKey: dBytes.toString('base64url'),
  };
}

function deriveVapidPublicKey(privateKeyBase64Url) {
  try {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.setPrivateKey(Buffer.from(privateKeyBase64Url, 'base64url'));
    return ecdh.getPublicKey(undefined, 'uncompressed').toString('base64url');
  } catch {
    return null;
  }
}

function unquoteValue(rawValue) {
  const trimmed = rawValue.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseEnvContent(content) {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const hasTrailingNewline = content.endsWith(eol);
  const lines =
    content.length === 0
      ? []
      : (hasTrailingNewline ? content.slice(0, -eol.length) : content).split(eol);

  const nonEmptyValues = new Map();
  const emptyLineInfo = new Map();

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const match = line.match(ENV_LINE_REGEX);
    if (!match) {
      continue;
    }

    const prefix = match[1] ?? '';
    const key = match[2];
    const separator = match[3] ?? '=';
    const rawValue = match[4] ?? '';
    const unquoted = unquoteValue(rawValue);

    if (unquoted.length > 0) {
      nonEmptyValues.set(key, unquoted);
      emptyLineInfo.delete(key);
    } else if (!nonEmptyValues.has(key)) {
      emptyLineInfo.set(key, { index, prefix, separator });
    }
  }

  return { eol, lines, nonEmptyValues, emptyLineInfo };
}

function ensureEnvKeys(content, requiredEntries) {
  const parsed = parseEnvContent(content);
  const updatedLines = [...parsed.lines];
  const linesToAppend = [];
  const preservedKeys = [...parsed.nonEmptyValues.keys()];
  const addedKeys = [];
  const resolvedValues = new Map(parsed.nonEmptyValues);

  for (const [key, value] of requiredEntries) {
    if (parsed.nonEmptyValues.has(key)) {
      continue;
    }

    const emptyEntry = parsed.emptyLineInfo.get(key);
    if (emptyEntry) {
      updatedLines[emptyEntry.index] = `${emptyEntry.prefix}${key}${emptyEntry.separator}${value}`;
    } else {
      linesToAppend.push(`${key}=${value}`);
    }
    addedKeys.push(key);
    resolvedValues.set(key, value);
  }

  const changed = addedKeys.length > 0;
  const allLines = [...updatedLines, ...linesToAppend];
  const nextContent = allLines.length > 0 ? `${allLines.join(parsed.eol)}${parsed.eol}` : '';

  return {
    changed,
    content: nextContent,
    preservedKeys,
    addedKeys,
    resolvedValues,
  };
}

function moveFileSync(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  try {
    fs.renameSync(source, destination);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'EXDEV') {
      fs.copyFileSync(source, destination);
      fs.unlinkSync(source);
    } else {
      throw error;
    }
  }
}

function formatKeyList(keys) {
  return keys.length > 0 ? keys.join(', ') : 'none';
}

export function parseRootArg(argv) {
  let rootDir = process.cwd();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--root') {
      const next = argv[index + 1];
      if (!next) {
        throw new Error('Missing value for --root option.');
      }
      rootDir = next;
      index += 1;
    } else if (arg.startsWith('--root=')) {
      const value = arg.slice('--root='.length);
      if (!value) {
        throw new Error('Missing value for --root option.');
      }
      rootDir = value;
    }
  }
  return path.resolve(rootDir);
}

export function setupLocalEnv(rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  const rootDevVarsPath = path.join(resolvedRoot, '.dev.vars');
  const rootDevVarsExamplePath = path.join(resolvedRoot, '.dev.vars.example');
  const apiDevVarsPath = path.join(resolvedRoot, 'apps', 'api', '.dev.vars');
  const webEnvLocalPath = path.join(resolvedRoot, 'apps', 'web', '.env.local');
  const webEnvExamplePath = path.join(resolvedRoot, 'apps', 'web', '.env.local.example');

  let apiFileCreated = false;

  if (fs.existsSync(rootDevVarsPath) && !fs.existsSync(apiDevVarsPath)) {
    moveFileSync(rootDevVarsPath, apiDevVarsPath);
    console.log('[env:setup] Moved .dev.vars -> apps/api/.dev.vars (verbatim).');
  } else if (!fs.existsSync(apiDevVarsPath)) {
    fs.mkdirSync(path.dirname(apiDevVarsPath), { recursive: true });
    if (fs.existsSync(rootDevVarsExamplePath)) {
      fs.copyFileSync(rootDevVarsExamplePath, apiDevVarsPath);
      console.log('[env:setup] Seeded apps/api/.dev.vars from .dev.vars.example.');
    } else {
      fs.writeFileSync(apiDevVarsPath, '', 'utf8');
      console.log('[env:setup] Created apps/api/.dev.vars.');
    }
    apiFileCreated = true;
  } else if (fs.existsSync(rootDevVarsPath)) {
    console.log(
      '[env:setup] apps/api/.dev.vars already exists; kept existing file without overwriting.',
    );
  }

  const existingApiContent = fs.readFileSync(apiDevVarsPath, 'utf8');
  const parsedApi = parseEnvContent(existingApiContent);
  const existingPublic = parsedApi.nonEmptyValues.get('VAPID_PUBLIC_KEY');
  const existingPrivate = parsedApi.nonEmptyValues.get('VAPID_PRIVATE_KEY');

  let nextPublic = existingPublic;
  let nextPrivate = existingPrivate;

  if (!existingPublic && !existingPrivate) {
    const generated = generateVapidKeyPair();
    nextPublic = generated.publicKey;
    nextPrivate = generated.privateKey;
  } else if (!existingPublic && existingPrivate) {
    nextPublic = deriveVapidPublicKey(existingPrivate) ?? generateVapidKeyPair().publicKey;
  } else if (existingPublic && !existingPrivate) {
    nextPrivate = generateVapidKeyPair().privateKey;
  }

  const apiResult = ensureEnvKeys(existingApiContent, [
    ['VAPID_PUBLIC_KEY', nextPublic],
    ['VAPID_PRIVATE_KEY', nextPrivate],
    ['VAPID_SUBJECT', DEFAULT_VAPID_SUBJECT],
    ['TURNSTILE_SECRET_KEY', DEFAULT_TURNSTILE_SECRET_KEY],
  ]);

  if (apiResult.changed || apiFileCreated) {
    fs.writeFileSync(apiDevVarsPath, apiResult.content, 'utf8');
  }

  console.log(
    `[env:setup] apps/api/.dev.vars — preserved: [${formatKeyList(apiResult.preservedKeys)}]; added: [${formatKeyList(apiResult.addedKeys)}].`,
  );

  const resolvedVapidPublicKey = apiResult.resolvedValues.get('VAPID_PUBLIC_KEY');

  if (!fs.existsSync(webEnvLocalPath)) {
    if (fs.existsSync(webEnvExamplePath)) {
      const exampleContent = fs.readFileSync(webEnvExamplePath, 'utf8');
      const webResult = ensureEnvKeys(exampleContent, [
        ['VITE_VAPID_PUBLIC_KEY', resolvedVapidPublicKey],
      ]);
      fs.mkdirSync(path.dirname(webEnvLocalPath), { recursive: true });
      fs.writeFileSync(webEnvLocalPath, webResult.content, 'utf8');
      console.log(
        `[env:setup] Created apps/web/.env.local from apps/web/.env.local.example — preserved: [${formatKeyList(webResult.preservedKeys)}]; added: [${formatKeyList(webResult.addedKeys)}].`,
      );
    }
  } else {
    const existingWebContent = fs.readFileSync(webEnvLocalPath, 'utf8');
    const webResult = ensureEnvKeys(existingWebContent, [
      ['VITE_VAPID_PUBLIC_KEY', resolvedVapidPublicKey],
    ]);
    if (webResult.changed) {
      fs.writeFileSync(webEnvLocalPath, webResult.content, 'utf8');
    }
    console.log(
      `[env:setup] apps/web/.env.local — preserved: [${formatKeyList(webResult.preservedKeys)}]; added: [${formatKeyList(webResult.addedKeys)}].`,
    );
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  try {
    const rootDir = parseRootArg(process.argv.slice(2));
    setupLocalEnv(rootDir);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected setup error.';
    console.error(`[env:setup] Error: ${message}`);
    process.exitCode = 1;
  }
}
