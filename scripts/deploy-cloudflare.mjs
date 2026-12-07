import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_WORKER_NAME = 'cedar-api';
const DEFAULT_D1_DATABASE_NAME = 'cedar-db';
const DEFAULT_R2_BUCKET_NAME = 'cedar-media';
const DEFAULT_APP_NAME = 'Cedar';
const DEFAULT_COMPATIBILITY_DATE = '2026-12-06';
const DEFAULT_AI_PRIMARY_MODEL = 'deepseek/deepseek-v4.1-flash';
const DEFAULT_AI_FALLBACK_MODEL = 'anthropic/claude-haiku-5.5';
const DEFAULT_CRONS = ['*/30 * * * *', '0 3 * * *'];
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORKER_NAME_REGEX = /^[a-z0-9][a-z0-9-]{0,62}$/;
const RESOURCE_NAME_REGEX = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const HOSTNAME_REGEX = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const ENV_LINE_REGEX = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

function readTrimmed(value) {
  return typeof value === 'string' ? value.trim() : '';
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

/**
 * Strips `//` and `/* ... *\/` comments and trailing commas from JSONC safely
 * without modifying string literals.
 */
export function stripJsoncComments(source) {
  let out = '';
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index];
    const next = source[index + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += ch;
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      index += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      index += 1;
      continue;
    }

    out += ch;
  }

  return out.replace(/,\s*([}\]])/g, '$1');
}

function readJsoncFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  try {
    const parsed = JSON.parse(stripJsoncComments(raw));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid JSONC';
    throw new Error(`Failed to parse ${filePath}: ${message}`);
  }
  return null;
}

function normalizeCustomDomain(rawDomain) {
  const trimmed = readTrimmed(rawDomain);
  if (trimmed.length === 0) {
    return '';
  }

  let candidate = trimmed;
  if (/^https?:\/\//i.test(candidate)) {
    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new Error(`Invalid CF_CUSTOM_DOMAIN URL: "${trimmed}"`);
    }
    if (parsed.pathname !== '/' || parsed.search.length > 0 || parsed.hash.length > 0) {
      throw new Error(
        `CF_CUSTOM_DOMAIN must be a bare hostname without path or query (example: app.example.com), received "${trimmed}".`,
      );
    }
    candidate = parsed.hostname;
  }

  candidate = candidate.replace(/\/+$/, '').toLowerCase();
  if (!HOSTNAME_REGEX.test(candidate)) {
    throw new Error(
      `Invalid CF_CUSTOM_DOMAIN hostname "${trimmed}". Expected a domain such as app.example.com.`,
    );
  }
  return candidate;
}

function extractDomainFromExistingConfig(existing) {
  if (!existing) {
    return '';
  }

  if (Array.isArray(existing.routes)) {
    for (const route of existing.routes) {
      if (
        route &&
        typeof route === 'object' &&
        route.custom_domain === true &&
        typeof route.pattern === 'string' &&
        route.pattern.trim().length > 0
      ) {
        return normalizeCustomDomain(route.pattern);
      }
    }
  }

  const rawApiUrl = readTrimmed(existing.vars?.API_URL);
  if (rawApiUrl.startsWith('https://')) {
    try {
      return normalizeCustomDomain(new URL(rawApiUrl).hostname);
    } catch {
      return '';
    }
  }

  return '';
}

function extractNonEmptySecretKeyNames(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const keys = [];
  const seen = new Set();

  for (const line of content.split(/\r?\n/)) {
    const trimmedLine = line.trim();
    if (trimmedLine.length === 0 || trimmedLine.startsWith('#')) {
      continue;
    }
    const match = ENV_LINE_REGEX.exec(line);
    if (!match) {
      continue;
    }
    const key = match[1];
    const value = unquoteValue(match[2] ?? '');
    if (value.length > 0 && !seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }

  return keys;
}

export function parseCliArgs(argv) {
  const options = {
    dryRun: false,
    skipMigrations: false,
    syncSecrets: false,
    help: false,
  };

  for (const arg of argv) {
    if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--skip-migrations') {
      options.skipMigrations = true;
    } else if (arg === '--sync-secrets') {
      options.syncSecrets = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`Unknown option: ${arg}. Use --help to see supported flags.`);
    }
  }

  return options;
}

function printUsage() {
  console.log(`Usage: node scripts/deploy-cloudflare.mjs [options]

Single-origin Cloudflare Workers + Static Assets deploy helper for Cedar.

Options:
  --dry-run          Validate config and print the execution plan without mutating files or running Wrangler
  --skip-migrations  Skip applying remote D1 migrations
  --sync-secrets     Upload secrets from apps/api/.dev.vars.production via \`wrangler secret bulk\`
  -h, --help         Show this help message

Environment variables (or fallback from gitignored apps/api/wrangler.deploy.jsonc):
  CF_WORKER_NAME           Worker name (default: cedar-api)
  CF_CUSTOM_DOMAIN         Custom domain for single-origin deploy (example: app.example.com)
  CF_D1_DATABASE_NAME      D1 database name (default: cedar-db)
  CF_D1_DATABASE_ID        D1 database UUID (required; must not be all zeros)
  CF_R2_BUCKET_NAME        R2 bucket name (default: cedar-media)
  VITE_APP_NAME            Public application name for web build (default: Cedar)
  VITE_APP_SHORT_NAME      Short PWA name for web build (defaults to VITE_APP_NAME)
  VITE_TURNSTILE_SITE_KEY  Optional Cloudflare Turnstile site key for web build
  VITE_VAPID_PUBLIC_KEY    Optional Web Push VAPID public key for web build
  AI_PRIMARY_MODEL         Primary OpenRouter model (default: ${DEFAULT_AI_PRIMARY_MODEL})
  AI_FALLBACK_MODEL        Fallback OpenRouter model (default: ${DEFAULT_AI_FALLBACK_MODEL})
  AI_GATEWAY_URL           Optional Cloudflare AI Gateway HTTPS URL

Example dry run:
  CF_CUSTOM_DOMAIN=app.example.com \\
  CF_D1_DATABASE_NAME=cedar-db \\
  CF_D1_DATABASE_ID=11111111-1111-4111-8111-111111111111 \\
  CF_R2_BUCKET_NAME=cedar-media \\
  node scripts/deploy-cloudflare.mjs --dry-run`);
}

export function resolveDeployConfig(env, repoRoot) {
  const apiDir = path.join(repoRoot, 'apps', 'api');
  const baseConfigPath = path.join(apiDir, 'wrangler.jsonc');
  const deployConfigPath = path.join(apiDir, 'wrangler.deploy.jsonc');
  const secretsFilePath = path.join(apiDir, '.dev.vars.production');

  const baseConfig = readJsoncFile(baseConfigPath);
  const existingDeployConfig = readJsoncFile(deployConfigPath);

  const workerName =
    readTrimmed(env.CF_WORKER_NAME) ||
    readTrimmed(existingDeployConfig?.name) ||
    readTrimmed(baseConfig?.name) ||
    DEFAULT_WORKER_NAME;

  if (!WORKER_NAME_REGEX.test(workerName)) {
    throw new Error(
      `Invalid CF_WORKER_NAME "${workerName}". Use lowercase letters, digits, and hyphens.`,
    );
  }

  const customDomain = readTrimmed(env.CF_CUSTOM_DOMAIN)
    ? normalizeCustomDomain(env.CF_CUSTOM_DOMAIN)
    : extractDomainFromExistingConfig(existingDeployConfig);

  const d1DatabaseName =
    readTrimmed(env.CF_D1_DATABASE_NAME) ||
    readTrimmed(existingDeployConfig?.d1_databases?.[0]?.database_name) ||
    DEFAULT_D1_DATABASE_NAME;

  if (!RESOURCE_NAME_REGEX.test(d1DatabaseName)) {
    throw new Error(
      `Invalid CF_D1_DATABASE_NAME "${d1DatabaseName}". Use lowercase letters, digits, hyphens, or underscores.`,
    );
  }

  const d1DatabaseId =
    readTrimmed(env.CF_D1_DATABASE_ID) ||
    readTrimmed(existingDeployConfig?.d1_databases?.[0]?.database_id);

  if (!d1DatabaseId || !UUID_REGEX.test(d1DatabaseId) || d1DatabaseId === ZERO_UUID) {
    throw new Error(
      'Missing or placeholder CF_D1_DATABASE_ID. Create your D1 database (`wrangler d1 create cedar-db`) and set CF_D1_DATABASE_ID (or configure apps/api/wrangler.deploy.jsonc).',
    );
  }

  const r2BucketName =
    readTrimmed(env.CF_R2_BUCKET_NAME) ||
    readTrimmed(existingDeployConfig?.r2_buckets?.[0]?.bucket_name) ||
    DEFAULT_R2_BUCKET_NAME;

  if (!RESOURCE_NAME_REGEX.test(r2BucketName)) {
    throw new Error(
      `Invalid CF_R2_BUCKET_NAME "${r2BucketName}". Use lowercase letters, digits, hyphens, or underscores.`,
    );
  }

  const compatibilityDate =
    readTrimmed(existingDeployConfig?.compatibility_date) ||
    readTrimmed(baseConfig?.compatibility_date) ||
    DEFAULT_COMPATIBILITY_DATE;

  const aiPrimaryModel =
    readTrimmed(env.AI_PRIMARY_MODEL) ||
    readTrimmed(existingDeployConfig?.vars?.AI_PRIMARY_MODEL) ||
    readTrimmed(baseConfig?.vars?.AI_PRIMARY_MODEL) ||
    DEFAULT_AI_PRIMARY_MODEL;

  const aiFallbackModel =
    readTrimmed(env.AI_FALLBACK_MODEL) ||
    readTrimmed(existingDeployConfig?.vars?.AI_FALLBACK_MODEL) ||
    readTrimmed(baseConfig?.vars?.AI_FALLBACK_MODEL) ||
    DEFAULT_AI_FALLBACK_MODEL;

  const aiGatewayUrl =
    readTrimmed(env.AI_GATEWAY_URL) || readTrimmed(existingDeployConfig?.vars?.AI_GATEWAY_URL);

  if (aiGatewayUrl.length > 0) {
    let parsedGateway;
    try {
      parsedGateway = new URL(aiGatewayUrl);
    } catch {
      throw new Error(`Invalid AI_GATEWAY_URL "${aiGatewayUrl}". Must be a valid HTTPS URL.`);
    }
    if (parsedGateway.protocol !== 'https:') {
      throw new Error(`AI_GATEWAY_URL must use https:// (received "${aiGatewayUrl}").`);
    }
  }

  const viteAppName = readTrimmed(env.VITE_APP_NAME) || DEFAULT_APP_NAME;
  const viteAppShortName = readTrimmed(env.VITE_APP_SHORT_NAME) || viteAppName;
  const viteTurnstileSiteKey = readTrimmed(env.VITE_TURNSTILE_SITE_KEY);
  const viteVapidPublicKey = readTrimmed(env.VITE_VAPID_PUBLIC_KEY);

  const origin = customDomain ? `https://${customDomain}` : '';
  const apiUrl = origin || readTrimmed(existingDeployConfig?.vars?.API_URL);
  const webUrl = origin || readTrimmed(existingDeployConfig?.vars?.WEB_URL);

  return {
    apiDir,
    deployConfigPath,
    secretsFilePath,
    existingDeployConfigUsed: existingDeployConfig !== null,
    workerName,
    customDomain,
    d1DatabaseName,
    d1DatabaseId,
    r2BucketName,
    compatibilityDate,
    aiPrimaryModel,
    aiFallbackModel,
    aiGatewayUrl,
    apiUrl,
    webUrl,
    viteAppName,
    viteAppShortName,
    viteTurnstileSiteKey,
    viteVapidPublicKey,
  };
}

export function buildWranglerDeployConfig(config) {
  const vars = {
    APP_ENV: 'production',
    AI_PRIMARY_MODEL: config.aiPrimaryModel,
    AI_FALLBACK_MODEL: config.aiFallbackModel,
  };

  if (config.aiGatewayUrl) {
    vars.AI_GATEWAY_URL = config.aiGatewayUrl;
  }
  if (config.apiUrl) {
    vars.API_URL = config.apiUrl;
  }
  if (config.webUrl) {
    vars.WEB_URL = config.webUrl;
  }

  const wranglerConfig = {
    $schema: './node_modules/wrangler/config-schema.json',
    name: config.workerName,
    main: 'src/index.ts',
    compatibility_date: config.compatibilityDate,
    compatibility_flags: ['nodejs_compat'],
    assets: {
      directory: '../web/dist',
      binding: 'ASSETS',
      not_found_handling: 'single-page-application',
      run_worker_first: ['/health', '/api/*', '/v1/*'],
    },
    ...(config.customDomain
      ? {
          workers_dev: false,
          preview_urls: false,
          routes: [
            {
              pattern: config.customDomain,
              custom_domain: true,
            },
          ],
        }
      : {}),
    observability: {
      enabled: true,
      head_sampling_rate: 1,
      logs: {
        enabled: true,
        invocation_logs: true,
      },
      traces: {
        enabled: true,
        head_sampling_rate: 0.2,
      },
    },
    ai: {
      binding: 'AI',
    },
    triggers: {
      crons: [...DEFAULT_CRONS],
    },
    d1_databases: [
      {
        binding: 'DB',
        database_name: config.d1DatabaseName,
        database_id: config.d1DatabaseId,
        migrations_dir: 'drizzle',
      },
    ],
    r2_buckets: [
      {
        binding: 'MEDIA_BUCKET',
        bucket_name: config.r2BucketName,
      },
    ],
    durable_objects: {
      bindings: [
        {
          name: 'USER_HUB',
          class_name: 'UserHubDO',
        },
      ],
    },
    migrations: [
      {
        tag: 'v1',
        new_sqlite_classes: ['UserHubDO'],
      },
    ],
    vars,
  };

  return wranglerConfig;
}

export function formatWranglerDeployJsonc(wranglerConfig) {
  return [
    '// Auto-generated by scripts/deploy-cloudflare.mjs — gitignored, NEVER commit.',
    JSON.stringify(wranglerConfig, null, 2),
    '',
  ].join('\n');
}

function runCommand(command, args, options = {}) {
  const { cwd, env, label } = options;
  const isWindows = process.platform === 'win32';
  const executable = isWindows && command === 'pnpm' ? process.env.ComSpec || 'cmd.exe' : command;
  const finalArgs = isWindows && command === 'pnpm' ? ['/d', '/c', 'pnpm', ...args] : args;

  console.log(`\n[deploy] ${label}`);
  const result = spawnSync(executable, finalArgs, {
    cwd,
    env,
    stdio: 'inherit',
  });

  if (result.error) {
    throw new Error(`Failed to execute ${command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${label} failed with exit code ${result.status ?? 1}.`);
  }
}

function validateSecretsFileIfNeeded(config, options) {
  if (!options.syncSecrets) {
    return [];
  }

  if (!fs.existsSync(config.secretsFilePath)) {
    throw new Error(
      'Cannot run --sync-secrets: apps/api/.dev.vars.production was not found. Create it with your production secrets before syncing.',
    );
  }

  const secretKeys = extractNonEmptySecretKeyNames(config.secretsFilePath);
  if (secretKeys.length === 0) {
    throw new Error(
      'Cannot run --sync-secrets: apps/api/.dev.vars.production contains no non-empty KEY=VALUE entries.',
    );
  }

  return secretKeys;
}

function buildWebBuildEnv(baseEnv, config) {
  const nextEnv = {
    ...baseEnv,
    VITE_API_URL: '',
    VITE_APP_NAME: config.viteAppName,
    VITE_APP_SHORT_NAME: config.viteAppShortName,
  };

  if (config.viteTurnstileSiteKey) {
    nextEnv.VITE_TURNSTILE_SITE_KEY = config.viteTurnstileSiteKey;
  }
  if (config.viteVapidPublicKey) {
    nextEnv.VITE_VAPID_PUBLIC_KEY = config.viteVapidPublicKey;
  }

  return nextEnv;
}

function printExecutionPlan(config, wranglerConfig, options, secretKeys) {
  console.log('[deploy] Configuration validated successfully.');
  console.log(
    `[deploy] Mode: ${options.dryRun ? 'DRY RUN (no files written, no Wrangler commands executed)' : 'LIVE DEPLOY'}`,
  );
  console.log('[deploy] Resolved non-secret deployment settings:');
  console.log(`  - Worker name:         ${config.workerName}`);
  console.log(`  - Custom domain:       ${config.customDomain || '(none — workers.dev default)'}`);
  console.log(`  - Single-origin URL:   ${config.apiUrl || '(unresolved — set CF_CUSTOM_DOMAIN)'}`);
  console.log(`  - D1 database:         ${config.d1DatabaseName} (${config.d1DatabaseId})`);
  console.log(`  - R2 media bucket:     ${config.r2BucketName}`);
  console.log(
    `  - Static assets:       ${wranglerConfig.assets.directory} (binding: ${wranglerConfig.assets.binding})`,
  );
  console.log(`  - run_worker_first:    ${wranglerConfig.assets.run_worker_first.join(', ')}`);
  console.log(`  - Workers AI binding:  ${wranglerConfig.ai.binding}`);
  console.log(`  - Cron triggers:       ${wranglerConfig.triggers.crons.join(', ')}`);
  console.log(
    `  - Observability:       logs=${wranglerConfig.observability.logs.enabled}, traces=${wranglerConfig.observability.traces.enabled}`,
  );
  console.log(`  - AI primary model:    ${config.aiPrimaryModel}`);
  console.log(`  - AI fallback model:   ${config.aiFallbackModel}`);
  console.log(`  - AI gateway URL:      ${config.aiGatewayUrl || '(direct OpenRouter)'}`);
  console.log(`  - Web app branding:    ${config.viteAppName} (short: ${config.viteAppShortName})`);
  console.log(
    `  - Web Turnstile key:   ${config.viteTurnstileSiteKey ? 'configured (from env)' : 'from .env.production.local / unset'}`,
  );
  console.log(
    `  - Web VAPID pub key:   ${config.viteVapidPublicKey ? 'configured (from env)' : 'from .env.production.local / unset'}`,
  );
  console.log('  - Wrangler config:     apps/api/wrangler.deploy.jsonc (gitignored)');

  console.log('\n[deploy] Execution plan:');
  console.log('  1. Privacy check:      node scripts/privacy-guard.mjs');
  console.log(
    `  2. Web PWA build:      VITE_API_URL="" VITE_APP_NAME="${config.viteAppName}" pnpm --filter @cedar/web build`,
  );
  console.log('     Write config:       apps/api/wrangler.deploy.jsonc');

  if (options.skipMigrations) {
    console.log('  3. D1 migrations:      SKIPPED (--skip-migrations)');
  } else {
    console.log(
      `  3. D1 migrations:      pnpm --filter @cedar/api exec wrangler d1 migrations apply ${config.d1DatabaseName} --remote --config wrangler.deploy.jsonc`,
    );
  }

  if (options.syncSecrets) {
    console.log(
      `  4. Sync secrets:       pnpm --filter @cedar/api exec wrangler secret bulk .dev.vars.production --config wrangler.deploy.jsonc (${secretKeys.length} keys: ${secretKeys.join(', ')})`,
    );
  } else {
    console.log(
      '  4. Sync secrets:       SKIPPED (pass --sync-secrets to upload apps/api/.dev.vars.production)',
    );
  }

  console.log(
    '  5. Deploy Worker:      pnpm --filter @cedar/api exec wrangler deploy --config wrangler.deploy.jsonc',
  );
}

export function runDeploy(
  argv = process.argv.slice(2),
  env = process.env,
  repoRoot = process.cwd(),
) {
  const options = parseCliArgs(argv);
  if (options.help) {
    printUsage();
    return { executed: false, dryRun: false };
  }

  const config = resolveDeployConfig(env, repoRoot);
  const wranglerConfig = buildWranglerDeployConfig(config);
  const secretKeys = validateSecretsFileIfNeeded(config, options);

  printExecutionPlan(config, wranglerConfig, options, secretKeys);

  if (options.dryRun) {
    console.log(
      '\n[deploy] Dry run complete. No files were written and no commands were executed.',
    );
    return { executed: false, dryRun: true, config, wranglerConfig };
  }

  // Step 1: Privacy guard
  runCommand(process.execPath, [path.join(repoRoot, 'scripts', 'privacy-guard.mjs')], {
    cwd: repoRoot,
    env,
    label: 'Step 1/5: Running repository privacy guard',
  });

  // Step 2: Build web PWA with same-origin API resolution
  runCommand('pnpm', ['--filter', '@cedar/web', 'build'], {
    cwd: repoRoot,
    env: buildWebBuildEnv(env, config),
    label: 'Step 2/5: Building @cedar/web PWA (same-origin VITE_API_URL="")',
  });

  // Write gitignored Wrangler deploy configuration
  const renderedConfig = formatWranglerDeployJsonc(wranglerConfig);
  fs.writeFileSync(config.deployConfigPath, renderedConfig, 'utf8');
  console.log('[deploy] Wrote gitignored apps/api/wrangler.deploy.jsonc.');

  // Step 3: Apply remote D1 migrations
  if (!options.skipMigrations) {
    runCommand(
      'pnpm',
      [
        '--filter',
        '@cedar/api',
        'exec',
        'wrangler',
        'd1',
        'migrations',
        'apply',
        config.d1DatabaseName,
        '--remote',
        '--config',
        'wrangler.deploy.jsonc',
      ],
      {
        cwd: repoRoot,
        env,
        label: `Step 3/5: Applying remote D1 migrations to ${config.d1DatabaseName}`,
      },
    );
  } else {
    console.log('\n[deploy] Step 3/5: Skipping remote D1 migrations (--skip-migrations).');
  }

  // Step 4: Optionally sync secrets from apps/api/.dev.vars.production
  if (options.syncSecrets) {
    runCommand(
      'pnpm',
      [
        '--filter',
        '@cedar/api',
        'exec',
        'wrangler',
        'secret',
        'bulk',
        '.dev.vars.production',
        '--config',
        'wrangler.deploy.jsonc',
      ],
      {
        cwd: repoRoot,
        env,
        label: `Step 4/5: Syncing ${secretKeys.length} production secret(s) via wrangler secret bulk`,
      },
    );
  } else {
    console.log('\n[deploy] Step 4/5: Skipping secret sync (--sync-secrets not provided).');
  }

  // Step 5: Deploy single-origin Worker + Static Assets
  runCommand(
    'pnpm',
    ['--filter', '@cedar/api', 'exec', 'wrangler', 'deploy', '--config', 'wrangler.deploy.jsonc'],
    {
      cwd: repoRoot,
      env,
      label: `Step 5/5: Deploying Worker "${config.workerName}" + Static Assets`,
    },
  );

  console.log(
    `\n[deploy] Deployment finished.${config.apiUrl ? ` Verify health at ${config.apiUrl}/health` : ''}`,
  );
  return { executed: true, dryRun: false, config, wranglerConfig };
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]).toLowerCase() ===
    path.resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isMain) {
  try {
    runDeploy();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected deployment error.';
    console.error(`[deploy] Error: ${message}`);
    process.exit(1);
  }
}
