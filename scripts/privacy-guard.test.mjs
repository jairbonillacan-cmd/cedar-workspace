import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const GUARD_SCRIPT = path.join(SCRIPT_DIR, 'privacy-guard.mjs');

function runCli(args, options = {}) {
  const env = { ...process.env, PRIVACY_DENYLIST: '', ...options.env };
  try {
    const stdout = execFileSync(process.execPath, [GUARD_SCRIPT, ...args], {
      cwd: options.cwd ?? REPO_ROOT,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { exitCode: 0, stdout, stderr: '' };
  } catch (error) {
    return {
      exitCode: error.status ?? 1,
      stdout: error.stdout?.toString() ?? '',
      stderr: error.stderr?.toString() ?? '',
    };
  }
}

function withTempDir(callback) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-privacy-guard-'));
  try {
    return callback(tempDir);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function writeFixture(rootDir, relPath, content) {
  const fullPath = path.join(rootDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
  return fullPath;
}

test('clean directory fixture passes with 0 findings', () => {
  withTempDir((tempDir) => {
    writeFixture(tempDir, 'README.md', '# Cedar Workspace\nAll clean documentation.\n');
    writeFixture(tempDir, '.dev.vars.example', 'VAPID_SUBJECT=mailto:notifications@cedar.local\n');
    writeFixture(tempDir, 'apps/web/.env.local.example', 'VITE_APP_NAME=Cedar\n');
    writeFixture(
      tempDir,
      'src/config.ts',
      [
        `export const contact = '${['dev', 'example.com'].join('@')}';`,
        `export const noreply = '${['bot', 'users.noreply.github.com'].join('@')}';`,
      ].join('\n'),
    );

    const result = runCli(['--dir', tempDir]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /0 findings/);
  });
});

test('secret prefixes fail and redact the matched secret to first 4 chars + ***', () => {
  withTempDir((tempDir) => {
    const openRouterKey = `${['sk', 'or', 'v1', ''].join('-')}abcd1234567890secret`;
    const openAiKey = `${['sk', 'proj', ''].join('-')}wxyz9876543210secret`;
    const anthropicKey = `${['sk', 'ant', ''].join('-')}api03secret987654321`;
    const googleOauth = `${['GOC', 'SPX', '-'].join('')}mysecretvalue12345`;
    const googleApi = `${['AI', 'za'].join('')}SyDummyKey1234567890abcd`;
    const pemHeader = `${['-----BE', 'GIN '].join('')}EC ${['PRI', 'VATE KEY-----'].join('')}`;
    const githubPat = `${['gh', 'p_'].join('')}1234567890abcdef12345678`;
    const githubFinePat = `${['github', '_pat_'].join('')}11AAAAAA0000000000_abcdef`;
    const slackToken = `${['xo', 'x'].join('')}b-1234567890-abcdef123456`;

    writeFixture(
      tempDir,
      'secrets.txt',
      [
        `OPENROUTER=${openRouterKey}`,
        `OPENAI=${openAiKey}`,
        `ANTHROPIC=${anthropicKey}`,
        `OAUTH=${googleOauth}`,
        `GAPI=${googleApi}`,
        pemHeader,
        `GH=${githubPat}`,
        `GH_FINE=${githubFinePat}`,
        `SLACK=${slackToken}`,
      ].join('\n'),
    );

    const result = runCli(['--dir', tempDir]);
    assert.equal(result.exitCode, 1);

    assert.match(result.stderr, /secrets\.txt:1 \[secret-openrouter\] .*sk-o\*\*\*/);
    assert.match(result.stderr, /secrets\.txt:2 \[secret-openai\] .*sk-p\*\*\*/);
    assert.match(result.stderr, /secrets\.txt:3 \[secret-anthropic\] .*sk-a\*\*\*/);
    assert.match(result.stderr, /secrets\.txt:4 \[secret-google-oauth\] .*GOCS\*\*\*/);
    assert.match(result.stderr, /secrets\.txt:5 \[secret-google-api\] .*AIza\*\*\*/);
    assert.match(result.stderr, /secrets\.txt:6 \[secret-private-key\] .*----\*\*\*/);
    assert.match(result.stderr, /secrets\.txt:7 \[secret-github-pat\] .*ghp_\*\*\*/);
    assert.match(result.stderr, /secrets\.txt:8 \[secret-github-pat\] .*gith\*\*\*/);
    assert.match(result.stderr, /secrets\.txt:9 \[secret-slack-token\] .*xoxb\*\*\*/);

    for (const leaked of [
      openRouterKey,
      openAiKey,
      anthropicKey,
      googleOauth,
      googleApi,
      pemHeader,
      githubPat,
      githubFinePat,
      slackToken,
    ]) {
      assert.equal(result.stderr.includes(leaked), false, `Output leaked raw secret: ${leaked}`);
      assert.equal(result.stdout.includes(leaked), false);
    }
  });
});

test('forbidden paths fail while .example variants pass', () => {
  withTempDir((tempDir) => {
    writeFixture(tempDir, '.dev.vars.example', 'API_URL=http://localhost:8787\n');
    writeFixture(tempDir, '.env.example', 'API_URL=http://localhost:8787\n');
    writeFixture(tempDir, 'apps/web/.env.local.example', 'VITE_APP_NAME=Cedar\n');

    const cleanResult = runCli(['--dir', tempDir]);
    assert.equal(cleanResult.exitCode, 0, cleanResult.stderr);

    writeFixture(tempDir, '.dev.vars', 'API_URL=http://localhost:8787\n');
    writeFixture(tempDir, 'apps/web/.env.local', 'VITE_APP_NAME=Cedar\n');
    writeFixture(tempDir, 'docs/private/notes.md', 'internal notes\n');
    writeFixture(tempDir, 'private/draft.txt', 'internal draft\n');
    writeFixture(tempDir, 'prompts/private/system.md', 'internal prompt\n');
    writeFixture(tempDir, 'certs/dev.pem', 'placeholder\n');
    writeFixture(tempDir, 'certs/dev.key', 'placeholder\n');
    writeFixture(tempDir, 'certs/dev.p12', 'placeholder\n');

    const dirtyResult = runCli(['--dir', tempDir]);
    assert.equal(dirtyResult.exitCode, 1);
    assert.match(dirtyResult.stderr, /\.dev\.vars:1 \[forbidden-path\]/);
    assert.match(dirtyResult.stderr, /apps\/web\/\.env\.local:1 \[forbidden-path\]/);
    assert.match(dirtyResult.stderr, /docs\/private\/notes\.md:1 \[forbidden-path\]/);
    assert.match(dirtyResult.stderr, /private\/draft\.txt:1 \[forbidden-path\]/);
    assert.match(dirtyResult.stderr, /prompts\/private\/system\.md:1 \[forbidden-path\]/);
    assert.match(dirtyResult.stderr, /certs\/dev\.pem:1 \[forbidden-path\]/);
    assert.match(dirtyResult.stderr, /certs\/dev\.key:1 \[forbidden-path\]/);
    assert.match(dirtyResult.stderr, /certs\/dev\.p12:1 \[forbidden-path\]/);
    assert.doesNotMatch(dirtyResult.stderr, /\.dev\.vars\.example/);
    assert.doesNotMatch(dirtyResult.stderr, /\.env\.local\.example/);
  });
});

test('personal email domains fail while @cedar.local and @example.com pass', () => {
  withTempDir((tempDir) => {
    const allowedCedar = ['alerts', ['cedar', 'local'].join('.')].join('@');
    const allowedExample = ['docs', ['example', 'com'].join('.')].join('@');
    const allowedOrg = ['team', ['example', 'org'].join('.')].join('@');
    const allowedGithub = ['dev', ['users', 'noreply', 'github', 'com'].join('.')].join('@');
    writeFixture(
      tempDir,
      'allowed.txt',
      [allowedCedar, allowedExample, allowedOrg, allowedGithub].join('\n'),
    );

    const passResult = runCli(['--dir', tempDir]);
    assert.equal(passResult.exitCode, 0, passResult.stderr);

    const personalEmails = [
      ['alice.person', ['gmail', 'com'].join('.')].join('@'),
      ['bob.person', ['hotmail', 'com'].join('.')].join('@'),
      ['carol.person', ['outlook', 'com'].join('.')].join('@'),
      ['dave.person', ['yahoo', 'com'].join('.')].join('@'),
      ['erin.person', ['icloud', 'com'].join('.')].join('@'),
    ];
    writeFixture(
      tempDir,
      'emails.txt',
      personalEmails.map((addr) => `contact: ${addr}`).join('\n'),
    );

    const failResult = runCli(['--dir', tempDir]);
    assert.equal(failResult.exitCode, 1);
    assert.match(failResult.stderr, /emails\.txt:1 \[personal-email\] .*alic\*\*\*/);
    assert.match(failResult.stderr, /emails\.txt:2 \[personal-email\] .*bob\.\*\*\*/);
    assert.match(failResult.stderr, /emails\.txt:3 \[personal-email\] .*caro\*\*\*/);
    assert.match(failResult.stderr, /emails\.txt:4 \[personal-email\] .*dave\*\*\*/);
    assert.match(failResult.stderr, /emails\.txt:5 \[personal-email\] .*erin\*\*\*/);
    for (const addr of personalEmails) {
      assert.equal(failResult.stderr.includes(addr), false);
    }
  });
});

test('hardcoded user home paths fail while generic placeholder usernames pass', () => {
  withTempDir((tempDir) => {
    const winSafe = ['C:', ['Us', 'ers'].join(''), 'example', 'repo'].join('\\');
    const macSafe = `/${['Us', 'ers'].join('')}/runner/work/cedar`;
    const macUserSafe = `/${['Us', 'ers'].join('')}/user/projects/cedar`;
    writeFixture(tempDir, 'safe-paths.txt', `${winSafe}\n${macSafe}\n${macUserSafe}\n`);

    const passResult = runCli(['--dir', tempDir]);
    assert.equal(passResult.exitCode, 0, passResult.stderr);

    const winBad = ['C:', ['Us', 'ers'].join(''), 'alice', 'project'].join('\\');
    const winSlashBad = ['C:', ['Us', 'ers'].join(''), 'bob', 'project'].join('/');
    const macBad = `/${['Us', 'ers'].join('')}/charlie/workspace`;
    writeFixture(tempDir, 'bad-paths.txt', `${winBad}\n${winSlashBad}\n${macBad}\n`);

    const failResult = runCli(['--dir', tempDir]);
    assert.equal(failResult.exitCode, 1);
    assert.match(failResult.stderr, /bad-paths\.txt:1 \[hardcoded-home-path\]/);
    assert.match(failResult.stderr, /bad-paths\.txt:2 \[hardcoded-home-path\]/);
    assert.match(failResult.stderr, /bad-paths\.txt:3 \[hardcoded-home-path\]/);
    assert.equal(failResult.stderr.includes('alice'), false);
    assert.equal(failResult.stderr.includes('bob'), false);
    assert.equal(failResult.stderr.includes('charlie'), false);
  });
});

test('custom PRIVACY_DENYLIST env term fails case-insensitively without leak', () => {
  withTempDir((tempDir) => {
    const secretTerm = ['Cedar', 'Synthetic', 'Token'].join('');
    writeFixture(tempDir, 'copy.md', `Do not mention ${secretTerm.toLowerCase()} in public.\n`);

    const passWithoutEnv = runCli(['--dir', tempDir], { env: { PRIVACY_DENYLIST: '' } });
    assert.equal(passWithoutEnv.exitCode, 0, passWithoutEnv.stderr);

    const failWithEnv = runCli(['--dir', tempDir], {
      env: { PRIVACY_DENYLIST: `unusedterm, ${secretTerm}` },
    });
    assert.equal(failWithEnv.exitCode, 1);
    assert.match(failWithEnv.stderr, /copy\.md:1 \[denylist\]/);
    assert.equal(failWithEnv.stderr.toLowerCase().includes(secretTerm.toLowerCase()), false);
  });
});

test('local JSON denylist file triggers failure when provided', () => {
  withTempDir((tempDir) => {
    const fixtureDir = path.join(tempDir, 'repo');
    const denylistFile = path.join(tempDir, 'denylist.json');
    const privateWord = ['Alpha', 'Private', 'Code'].join('');

    writeFixture(fixtureDir, 'notes.md', `Reference to ${privateWord} here.\n`);
    fs.writeFileSync(denylistFile, JSON.stringify([privateWord]), 'utf8');

    const result = runCli(['--dir', fixtureDir, '--denylist', denylistFile]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /notes\.md:1 \[denylist\]/);
    assert.equal(result.stderr.toLowerCase().includes(privateWord.toLowerCase()), false);
  });
});

test('git mode auto-loads gitignored docs/private/privacy-denylist.json', () => {
  withTempDir((tempDir) => {
    const privateWord = ['Beta', 'Hidden', 'Codename'].join('');
    execFileSync('git', ['init'], { cwd: tempDir, stdio: 'ignore' });
    writeFixture(tempDir, '.gitignore', 'docs/private/\n');
    writeFixture(tempDir, 'docs/private/privacy-denylist.json', JSON.stringify([privateWord]));
    writeFixture(tempDir, 'README.md', `Clean intro mentioning ${privateWord}.\n`);
    execFileSync('git', ['add', '.gitignore', 'README.md'], { cwd: tempDir, stdio: 'ignore' });

    const failResult = runCli([], { cwd: tempDir });
    assert.equal(failResult.exitCode, 1);
    assert.match(failResult.stderr, /README\.md:1 \[denylist\]/);
    assert.doesNotMatch(failResult.stderr, /forbidden-path/);
    assert.equal(failResult.stderr.toLowerCase().includes(privateWord.toLowerCase()), false);

    writeFixture(tempDir, 'README.md', 'Completely clean public readme.\n');
    const passResult = runCli([], { cwd: tempDir });
    assert.equal(passResult.exitCode, 0, passResult.stderr);
  });
});

test('commit-msg mode catches leaks and passes clean commit messages', () => {
  withTempDir((tempDir) => {
    const cleanMsg = writeFixture(
      tempDir,
      'COMMIT_CLEAN',
      'feat(sync): add idempotent batch mutation handler\n',
    );
    const cleanResult = runCli(['--commit-msg', cleanMsg]);
    assert.equal(cleanResult.exitCode, 0, cleanResult.stderr);

    const leakedKey = `${['sk', 'or', 'v1', ''].join('-')}commitmsg99999999`;
    const dirtyMsg = writeFixture(tempDir, 'COMMIT_DIRTY', `chore: debug with ${leakedKey}\n`);
    const dirtyResult = runCli(['--commit-msg', dirtyMsg]);
    assert.equal(dirtyResult.exitCode, 1);
    assert.match(dirtyResult.stderr, /\[secret-openrouter\] .*sk-o\*\*\*/);
    assert.equal(dirtyResult.stderr.includes(leakedKey), false);
  });
});

test('binary extensions are skipped during content scan', () => {
  withTempDir((tempDir) => {
    const fakeSecret = `${['sk', 'or', 'v1', ''].join('-')}binaryskip123456`;
    writeFixture(tempDir, 'assets/logo.png', fakeSecret);

    const result = runCli(['--dir', tempDir]);
    assert.equal(result.exitCode, 0, result.stderr);
  });
});

test('running privacy-guard against current repository passes cleanly', () => {
  const result = runCli([]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /Privacy guard passed: 0 findings/);
});
