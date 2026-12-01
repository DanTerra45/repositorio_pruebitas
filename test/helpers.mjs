import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../', import.meta.url));
export function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'tddlab-events-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'script'));
  for (const name of ['tdd-events.js', 'tdd-history.js', 'tdd-legacy.js', 'tdd-sync.js', 'tdd-rewrites.js', 'tddScript.js']) {
    copyFileSync(join(source, 'script', name), join(root, 'script', name));
  }
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.name', 'Autor de prueba');
  git(root, 'config', 'user.email', 'author@example.invalid');
  git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'config', 'core.hooksPath', '.git/no-hooks');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'chore: preparar ejercicio');
  return root;
}
export function git(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
export function node(root, code) {
  return execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: root, encoding: 'utf8' }).trim();
}
export function record(root, success = true) {
  const run = { eventId: randomUUID(), numPassedTests: success ? 1 : 0, failedTests: success ? 0 : 1,
    numTotalTests: 1, timestamp: Date.now(), success, coverage: 50 };
  node(root, `import { recordExecution } from './script/tdd-events.js'; recordExecution(${JSON.stringify(run)});`);
  return run;
}
export function pending(root) {
  return JSON.parse(node(root, "import { pendingRuns } from './script/tdd-events.js'; console.log(JSON.stringify(pendingRuns()));"));
}
export function close(root, title) {
  node(root, "await import('./script/tdd-events.js');");
  execFileSync(process.execPath, ['script/tdd-events.js', 'stage'], { cwd: root });
  git(root, 'commit', '-m', title);
  const sha = git(root, 'rev-parse', 'HEAD');
  execFileSync(process.execPath, ['script/tdd-events.js', 'ack'], { cwd: root });
  assert.equal(git(root, 'rev-parse', 'HEAD'), sha);
  return sha;
}
