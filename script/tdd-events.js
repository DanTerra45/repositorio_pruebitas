import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import console from 'node:console';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const gitOptions = { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 };
export const git = (...args) => execFileSync('git', args, gitOptions);
export const eventsDirectory = 'script/tdd-events';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function currentBranch() {
  const result = spawnSync('git', ['symbolic-ref', '--quiet', 'HEAD'], gitOptions);
  if (result.error) {
    throw result.error;
  }
  const ref = result.stdout.trim();
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : undefined;
}

function pendingDirectory(ref) {
  const key = createHash('sha256').update(ref).digest('hex');
  return join(git('rev-parse', '--absolute-git-dir').trim(), 'tddlab', 'pending', key);
}

export function executionContext() {
  const branch = currentBranch();
  const ref = branch ? `refs/heads/${branch}` : git('rev-parse', 'HEAD').trim();
  return {
    directory: pendingDirectory(ref),
    branch,
  };
}

export function parseCycle(text) {
  if (!text.endsWith('\n')) {
    throw new Error('El ciclo TDD termina con un registro incompleto.');
  }
  return text.trimEnd().split('\n').map((line) => JSON.parse(line));
}

export function recordExecution(execution, { directory, branch } = executionContext()) {
  if (!uuid.test(execution.eventId)) {
    throw new Error('La ejecución TDD no tiene un identificador válido.');
  }
  mkdirSync(directory, { recursive: true });
  const path = join(directory, execution.eventId);
  writeFileSync(`${path}.tmp`, JSON.stringify({ ...execution, branch }), { flag: 'wx' });
  renameSync(`${path}.tmp`, `${path}.json`);
}

function readPending(directory) {
  const names = existsSync(directory) ? readdirSync(directory) : [];
  const runs = [];
  for (const name of names) {
    const id = name.slice(0, -5);
    if (!name.endsWith('.json') || !uuid.test(id)) {
      continue;
    }
    const path = join(directory, name);
    let text;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') {
        continue;
      }
      throw error;
    }
    const run = JSON.parse(text);
    if (run.eventId !== id) {
      throw new Error(`La ejecución TDD no coincide con su archivo: ${name}`);
    }
    runs.push(run);
  }
  return runs.sort((a, b) => a.timestamp - b.timestamp || a.eventId.localeCompare(b.eventId));
}

function cyclePath(id) {
  return `${eventsDirectory}/${id}.jsonl`;
}

function committedPending(runs) {
  const committed = new Map();
  if (runs.length === 0) {
    return committed;
  }
  const head = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], gitOptions);
  if (head.error) {
    throw head.error;
  }
  const ref = head.stdout.trim();
  if (!ref) {
    return committed;
  }
  const paths = new Set(git('ls-tree', '-r', '--name-only', '-z', ref, '--', eventsDirectory).split('\0'));
  for (const { eventId } of runs) {
    const path = cyclePath(eventId);
    if (paths.has(path)) {
      const ids = parseCycle(git('show', `${ref}:${path}`)).map((run) => run.eventId);
      committed.set(path, ids);
    }
  }
  return committed;
}

function remainingRuns(directory, acknowledge = false) {
  const runs = readPending(directory);
  const confirmed = new Set();
  for (const [path, ids] of committedPending(runs)) {
    ids.forEach((id) => confirmed.add(id));
    if (!acknowledge) {
      continue;
    }
    if (git('diff', '--cached', '--diff-filter=D', '--name-only', '--', path).trim()) {
      // A path-limited commit adds the cycle to a temporary index.
      git('restore', '--staged', '--', path);
    }
    const anchor = path.slice(eventsDirectory.length + 1, -6);
    // Remove the anchor last so a retry can still find the cycle in HEAD.
    for (const id of [...ids.filter((eventId) => eventId !== anchor), anchor]) {
      if (uuid.test(id)) {
        rmSync(join(directory, `${id}.json`), { force: true });
      }
    }
  }
  return runs.filter((run) => !confirmed.has(run.eventId));
}

export function pendingRuns(context = executionContext()) {
  return remainingRuns(context.directory);
}

function acknowledgePending() {
  const directory = join(git('rev-parse', '--absolute-git-dir').trim(), 'tddlab', 'pending');
  if (!existsSync(directory)) {
    return;
  }
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      remainingRuns(join(directory, entry.name), true);
    }
  }
}

function recoverPending(from) {
  const target = executionContext();
  if (!from || !target.branch || from === target.branch) {
    throw new Error('Cambia a la rama de destino y usa npm run tdd:recover -- --from <rama anterior>.');
  }
  const source = pendingDirectory(`refs/heads/${from}`);
  const runs = remainingRuns(source, true);
  for (const run of runs) {
    const destination = join(target.directory, `${run.eventId}.json`);
    if (existsSync(destination)) {
      if (!isDeepStrictEqual(JSON.parse(readFileSync(destination, 'utf8')), run)) {
        throw new Error(`La ejecución ${run.eventId} ya tiene datos distintos en la rama de destino.`);
      }
    } else {
      recordExecution(run, { directory: target.directory, branch: run.branch });
    }
    rmSync(join(source, `${run.eventId}.json`), { force: true });
  }
  return runs.length;
}

function stageCycle() {
  if (existsSync(resolve(root, git('rev-parse', '--git-path', 'MERGE_HEAD').trim()))) {
    return;
  }
  const squash = existsSync(resolve(root, git('rev-parse', '--git-path', 'SQUASH_MSG').trim()));
  const runs = remainingRuns(executionContext().directory, true);
  const staged = git('diff', '--cached', '--name-only', '-z', '--', eventsDirectory).split('\0').filter(Boolean);
  const prepared = staged.filter(path => runs.some(({ eventId }) => cyclePath(eventId) === path));
  if (prepared.length > 1 || (!squash && prepared.length !== staged.length)) {
    throw new Error('Hay archivos de ciclos en el índice que no corresponden a esta rama. Sácalos del índice antes de confirmar.');
  }
  if (runs.length) {
    const path = prepared[0] ?? cyclePath(runs[0].eventId);
    mkdirSync(join(root, eventsDirectory), { recursive: true });
    writeFileSync(join(root, path), runs.map((run) => JSON.stringify(run) + '\n').join(''));
    git('add', '--', path);
  }
  const plan = join(git('rev-parse', '--absolute-git-dir').trim(), 'tddlab', 'squash-plan.json');
  if (squash) {
    const message = readFileSync(resolve(root, git('rev-parse', '--git-path', 'SQUASH_MSG').trim()), 'utf8');
    const from = [...message.matchAll(/^commit ([a-f0-9]{40,64})$/gm)].map(match => match[1]);
    const value = { id: randomUUID(), from, parent: git('rev-parse', 'HEAD').trim(), tree: git('write-tree').trim() };
    mkdirSync(dirname(plan), { recursive: true });
    writeFileSync(`${plan}.tmp`, JSON.stringify(value));
    renameSync(`${plan}.tmp`, plan);
  } else {
    rmSync(plan, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv[2] === 'stage') {
    stageCycle();
  } else if (process.argv[2] === 'ack') {
    acknowledgePending();
  } else if (process.argv[2] === 'recover') {
    const { values } = parseArgs({ args: process.argv.slice(3), options: { from: { type: 'string' } } });
    const recovered = recoverPending(values.from);
    console.log(`TDD: ${recovered} ejecuciones recuperadas de ${values.from}; conservan su UUID y rama registrados.`);
  }
}
