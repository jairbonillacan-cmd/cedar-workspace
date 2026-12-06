import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.woff',
  '.woff2',
  '.pdf',
  '.zip',
  '.mp3',
  '.webm',
  '.ogg',
]);

const FORBIDDEN_EXTENSIONS = new Set(['.pem', '.key', '.p12']);

const FORBIDDEN_DIR_PREFIXES = [
  ['docs', 'private', ''].join('/'),
  ['prompts', 'private', ''].join('/'),
  ['config', 'private', ''].join('/'),
  ['private', ''].join('/'),
];

const SKIP_DIRS = new Set(['.git', 'node_modules']);

const ALLOWED_HOME_USERS = new Set(['example', 'runner', 'user']);

const ALLOWED_EMAIL_DOMAINS = new Set([
  ['cedar', 'local'].join('.'),
  ['example', 'com'].join('.'),
  ['example', 'org'].join('.'),
  ['users', 'noreply', 'github', 'com'].join('.'),
]);

const PERSONAL_EMAIL_DOMAINS = new Set([
  ['gmail', 'com'].join('.'),
  ['hotmail', 'com'].join('.'),
  ['outlook', 'com'].join('.'),
  ['yahoo', 'com'].join('.'),
  ['icloud', 'com'].join('.'),
]);

const SECRET_RULES = [
  {
    id: 'secret-openrouter',
    label: 'OpenRouter API key',
    regex: new RegExp(
      `(?<![A-Za-z0-9_-])${['sk', 'or', 'v1', ''].join('-')}[A-Za-z0-9_-]{4,}`,
      'g',
    ),
  },
  {
    id: 'secret-openai',
    label: 'OpenAI API key',
    regex: new RegExp(
      `(?<![A-Za-z0-9_-])${['sk', 'proj', ''].join('-')}[A-Za-z0-9_-]{4,}`,
      'g',
    ),
  },
  {
    id: 'secret-anthropic',
    label: 'Anthropic API key',
    regex: new RegExp(
      `(?<![A-Za-z0-9_-])${['sk', 'ant', ''].join('-')}[A-Za-z0-9_-]{4,}`,
      'g',
    ),
  },
  {
    id: 'secret-google-oauth',
    label: 'Google OAuth client secret',
    regex: new RegExp(
      `(?<![A-Za-z0-9_-])${['GOC', 'SPX', '-'].join('')}[A-Za-z0-9_-]{4,}`,
      'g',
    ),
  },
  {
    id: 'secret-google-api',
    label: 'Google API key',
    regex: new RegExp(
      `(?<![A-Za-z0-9_-])${['AI', 'za'].join('')}[0-9A-Za-z_-]{20,}`,
      'g',
    ),
  },
  {
    id: 'secret-private-key',
    label: 'PEM private key',
    regex: new RegExp(
      [
        '(?:-----)?',
        ['BE', 'GIN '].join(''),
        '(?:[A-Z0-9 ]{1,30} )?',
        ['PRI', 'VATE KEY'].join(''),
        '(?:-----)?',
      ].join(''),
      'g',
    ),
  },
  {
    id: 'secret-github-pat',
    label: 'GitHub personal access token',
    regex: new RegExp(
      `\\b(?:${[
        `${['gh', 'p_'].join('')}[A-Za-z0-9]{8,}`,
        `${['github', '_pat_'].join('')}[A-Za-z0-9_]{8,}`,
      ].join('|')})`,
      'g',
    ),
  },
  {
    id: 'secret-slack-token',
    label: 'Slack token',
    regex: new RegExp(`\\b${['xo', 'x'].join('')}[baprs]-[A-Za-z0-9-]{8,}`, 'g'),
  },
];

const WINDOWS_HOME_REGEX = new RegExp(
  `[A-Za-z]:(?:\\\\+|\\/)${['Us', 'ers'].join('')}(?:\\\\+|\\/)([^\\\\/\\s'"\`<>|),;]+)`,
  'gi',
);

const MACOS_HOME_REGEX = new RegExp(
  `(?:^|[\\s'"\`=(:,]|file:\\/\\/)(\\/${['Us', 'ers'].join('')}\\/([^\\/\\s'"\`<>|),;]+)\\/)`,
  'g',
);

const EMAIL_REGEX = /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

export function redactValue(value) {
  if (value.length <= 4) {
    return '***';
  }
  return `${value.slice(0, 4)}***`;
}

export function parseEnvDenylist(rawValue) {
  if (!rawValue) {
    return [];
  }
  return rawValue
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function loadFileDenylist(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return [];
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid JSON in denylist file ${filePath}: ${error.message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`Denylist file ${filePath} must be a JSON array of strings`);
  }
  return parsed
    .filter((entry) => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function normalizeDenylistTerms(terms) {
  const seen = new Set();
  const normalized = [];
  for (const term of terms) {
    const lower = term.toLowerCase();
    if (lower.length > 0 && !seen.has(lower)) {
      seen.add(lower);
      normalized.push(lower);
    }
  }
  return normalized;
}

export function checkForbiddenPath(relPath) {
  const normalized = relPath.replaceAll('\\', '/').replace(/^\.\//, '');
  const lowerPath = normalized.toLowerCase();

  for (const prefix of FORBIDDEN_DIR_PREFIXES) {
    if (lowerPath.startsWith(prefix)) {
      return {
        file: normalized,
        line: 1,
        rule: 'forbidden-path',
        message: `Tracked file inside forbidden private directory (${prefix})`,
      };
    }
  }

  const base = path.posix.basename(lowerPath);
  if (base === '.dev.vars' || (base.startsWith('.dev.vars.') && !base.endsWith('.example'))) {
    return {
      file: normalized,
      line: 1,
      rule: 'forbidden-path',
      message: 'Forbidden local vars file tracked (only *.example is allowed)',
    };
  }

  if (base === '.env' || (base.startsWith('.env.') && !base.endsWith('.example'))) {
    return {
      file: normalized,
      line: 1,
      rule: 'forbidden-path',
      message: 'Forbidden environment file tracked (only *.example is allowed)',
    };
  }

  const ext = path.posix.extname(base);
  if (FORBIDDEN_EXTENSIONS.has(ext)) {
    return {
      file: normalized,
      line: 1,
      rule: 'forbidden-path',
      message: `Forbidden key/certificate file tracked (${ext})`,
    };
  }

  if (base.endsWith('.private.md')) {
    return {
      file: normalized,
      line: 1,
      rule: 'forbidden-path',
      message: 'Forbidden private markdown file tracked',
    };
  }

  return null;
}

export function isBinaryExtension(relPath) {
  const ext = path.posix.extname(relPath.replaceAll('\\', '/')).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

export function scanTextContent(displayPath, content, denylistTerms = []) {
  const findings = [];
  const lines = content.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineNumber = index + 1;

    for (const rule of SECRET_RULES) {
      rule.regex.lastIndex = 0;
      let match = rule.regex.exec(line);
      while (match !== null) {
        findings.push({
          file: displayPath,
          line: lineNumber,
          rule: rule.id,
          message: `${rule.label} detected (${redactValue(match[0])})`,
        });
        match = rule.regex.exec(line);
      }
    }

    WINDOWS_HOME_REGEX.lastIndex = 0;
    let winMatch = WINDOWS_HOME_REGEX.exec(line);
    while (winMatch !== null) {
      const username = winMatch[1].toLowerCase();
      if (!ALLOWED_HOME_USERS.has(username)) {
        findings.push({
          file: displayPath,
          line: lineNumber,
          rule: 'hardcoded-home-path',
          message: `Hardcoded user home path detected (${redactValue(winMatch[0])})`,
        });
      }
      winMatch = WINDOWS_HOME_REGEX.exec(line);
    }

    MACOS_HOME_REGEX.lastIndex = 0;
    let macMatch = MACOS_HOME_REGEX.exec(line);
    while (macMatch !== null) {
      const matchedPath = macMatch[1];
      const username = macMatch[2].toLowerCase();
      if (!ALLOWED_HOME_USERS.has(username)) {
        findings.push({
          file: displayPath,
          line: lineNumber,
          rule: 'hardcoded-home-path',
          message: `Hardcoded user home path detected (${redactValue(matchedPath)})`,
        });
      }
      macMatch = MACOS_HOME_REGEX.exec(line);
    }

    EMAIL_REGEX.lastIndex = 0;
    let emailMatch = EMAIL_REGEX.exec(line);
    while (emailMatch !== null) {
      const fullEmail = emailMatch[0];
      const domain = emailMatch[1].toLowerCase();
      if (!ALLOWED_EMAIL_DOMAINS.has(domain) && PERSONAL_EMAIL_DOMAINS.has(domain)) {
        findings.push({
          file: displayPath,
          line: lineNumber,
          rule: 'personal-email',
          message: `Personal email domain detected (${redactValue(fullEmail)})`,
        });
      }
      emailMatch = EMAIL_REGEX.exec(line);
    }

    if (denylistTerms.length > 0) {
      const lineLower = line.toLowerCase();
      for (const term of denylistTerms) {
        if (lineLower.includes(term)) {
          findings.push({
            file: displayPath,
            line: lineNumber,
            rule: 'denylist',
            message: 'Custom privacy denylist term detected (***)',
          });
        }
      }
    }
  }

  return findings;
}

function getGitRoot(cwd) {
  try {
    const out = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    return out || cwd;
  } catch {
    return cwd;
  }
}

function listTrackedFiles(rootDir) {
  const output = execFileSync('git', ['ls-files', '-z'], {
    cwd: rootDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return output
    .split('\0')
    .filter((entry) => entry.length > 0)
    .map((entry) => entry.replaceAll('\\', '/'));
}

function listDirectoryFiles(baseDir) {
  const results = [];

  function walk(currentDir, relPrefix) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) {
          continue;
        }
        const nextPrefix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        walk(path.join(currentDir, entry.name), nextPrefix);
      } else if (entry.isFile()) {
        const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        results.push(relPath);
      }
    }
  }

  walk(baseDir, '');
  return results;
}

function scanFiles(rootDir, relPaths, denylistTerms) {
  const findings = [];

  for (const relPath of relPaths) {
    const pathFinding = checkForbiddenPath(relPath);
    if (pathFinding) {
      findings.push(pathFinding);
    }

    if (isBinaryExtension(relPath)) {
      continue;
    }

    const absPath = path.join(rootDir, relPath);
    if (!fs.existsSync(absPath)) {
      continue;
    }

    const stats = fs.statSync(absPath);
    if (!stats.isFile()) {
      continue;
    }

    const buffer = fs.readFileSync(absPath);
    if (buffer.includes(0)) {
      continue;
    }

    const content = buffer.toString('utf8');
    findings.push(...scanTextContent(relPath, content, denylistTerms));
  }

  return findings;
}

function parseArgs(argv) {
  const options = {
    dir: null,
    commitMsg: null,
    denylistFile: null,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dir') {
      const value = argv[index + 1];
      if (!value) {
        throw new Error('Missing value for --dir');
      }
      options.dir = value;
      index += 1;
    } else if (arg === '--commit-msg') {
      const value = argv[index + 1];
      if (!value) {
        throw new Error('Missing value for --commit-msg');
      }
      options.commitMsg = value;
      index += 1;
    } else if (arg === '--denylist') {
      const value = argv[index + 1];
      if (!value) {
        throw new Error('Missing value for --denylist');
      }
      options.denylistFile = value;
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (options.dir && options.commitMsg) {
    throw new Error('Cannot combine --dir and --commit-msg');
  }

  return options;
}

export function formatFinding(finding) {
  return `${finding.file}:${finding.line} [${finding.rule}] ${finding.message}`;
}

export function runGuard(argv = process.argv.slice(2), env = process.env, cwd = process.cwd()) {
  const options = parseArgs(argv);
  const envTerms = parseEnvDenylist(env.PRIVACY_DENYLIST);

  let findings = [];
  let scannedCount = 0;

  if (options.commitMsg) {
    const commitMsgPath = path.resolve(cwd, options.commitMsg);
    if (!fs.existsSync(commitMsgPath)) {
      throw new Error(`Commit message file not found: ${options.commitMsg}`);
    }
    const repoRoot = getGitRoot(cwd);
    const localDenylistPath =
      options.denylistFile !== null
        ? path.resolve(cwd, options.denylistFile)
        : path.join(repoRoot, 'docs', 'private', 'privacy-denylist.json');
    const fileTerms = loadFileDenylist(localDenylistPath);
    const denylistTerms = normalizeDenylistTerms([...envTerms, ...fileTerms]);

    const content = fs.readFileSync(commitMsgPath, 'utf8');
    findings = scanTextContent(options.commitMsg.replaceAll('\\', '/'), content, denylistTerms);
    scannedCount = 1;
  } else if (options.dir) {
    const targetDir = path.resolve(cwd, options.dir);
    if (!fs.existsSync(targetDir)) {
      throw new Error(`Target directory not found: ${options.dir}`);
    }
    const fileTerms =
      options.denylistFile !== null
        ? loadFileDenylist(path.resolve(cwd, options.denylistFile))
        : [];
    const denylistTerms = normalizeDenylistTerms([...envTerms, ...fileTerms]);

    const relPaths = listDirectoryFiles(targetDir);
    findings = scanFiles(targetDir, relPaths, denylistTerms);
    scannedCount = relPaths.length;
  } else {
    const repoRoot = getGitRoot(cwd);
    const localDenylistPath =
      options.denylistFile !== null
        ? path.resolve(cwd, options.denylistFile)
        : path.join(repoRoot, 'docs', 'private', 'privacy-denylist.json');
    const fileTerms = loadFileDenylist(localDenylistPath);
    const denylistTerms = normalizeDenylistTerms([...envTerms, ...fileTerms]);

    const relPaths = listTrackedFiles(repoRoot);
    findings = scanFiles(repoRoot, relPaths, denylistTerms);
    scannedCount = relPaths.length;
  }

  return { findings, scannedCount };
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]).toLowerCase() ===
    path.resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isMain) {
  try {
    const { findings, scannedCount } = runGuard();
    if (findings.length > 0) {
      for (const finding of findings) {
        console.error(formatFinding(finding));
      }
      const count = findings.length;
      console.error(`Privacy guard failed: ${count} finding(s) across ${scannedCount} target(s).`);
      process.exit(1);
    }
    console.log(`Privacy guard passed: 0 findings across ${scannedCount} scanned target(s).`);
  } catch (error) {
    console.error(`Privacy guard error: ${error.message}`);
    process.exit(1);
  }
}
