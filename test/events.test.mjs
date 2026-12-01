import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, git, node, record, pending, close } from './helpers.mjs';

test('preserva ejecuciones simultáneas en el mismo checkout', async (t) => {
  const root = fixture(t);
  const code = "import { randomUUID } from 'node:crypto'; import { recordExecution } from './script/tdd-events.js'; for(let i=0;i<10;i++) recordExecution({ eventId:randomUUID(), numPassedTests:1, failedTests:0, numTotalTests:1, timestamp:Date.now(), success:true, coverage:100 });";
  await Promise.all(Array.from({ length: 4 }, () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd: root });
    child.once('error', reject);
    child.once('close', (status) => status === 0 ? resolve() : reject(new Error(`Capture failed: ${status}`)));
  })));
  assert.equal(pending(root).length, 40);
  assert.equal(new Set(pending(root).map((run) => run.eventId)).size, 40);
});

test('separa pendientes por rama y conserva un fallo con cero aprobadas', (t) => {
  const root = fixture(t);
  record(root, false);
  git(root, 'switch', '-c', 'feature/rounding');
  assert.deepEqual(pending(root), []);
  record(root);
  assert.equal(pending(root)[0].branch, 'feature/rounding');
  git(root, 'switch', 'main');
  assert.equal(pending(root)[0].success, false);
  assert.equal(pending(root)[0].numPassedTests, 0);
});

test('recupera un ciclo preparado y confirma sin reescribir el SHA', (t) => {
  const root = fixture(t);
  record(root, false);
  execFileSync(process.execPath, ['script/tdd-events.js', 'stage'], { cwd: root });
  record(root);
  const sha = close(root, 'fix: completar el ciclo');
  assert.deepEqual(pending(root), []);
  const cycles = JSON.parse(node(root, `import { readCycles } from './script/tdd-history.js'; console.log(JSON.stringify([...readCycles('${sha}')]));`));
  assert.equal(cycles.length, 1);
  assert.equal(cycles[0][0], sha);
  assert.equal(cycles[0][1].length, 2);
});

test('integra dos ramas conservando sus ciclos y los dos padres del merge', (t) => {
  const root = fixture(t);
  const base = git(root, 'rev-parse', 'HEAD');
  git(root, 'switch', '-c', 'feature/discount');
  const red = record(root, false);
  const left = close(root, 'test: registrar descuento');
  git(root, 'switch', '-c', 'feature/rounding', base);
  const green = record(root);
  const right = close(root, 'test: registrar redondeo');
  git(root, 'merge', '--no-ff', 'feature/discount', '-m', 'merge: integrar ciclos');
  const sha = git(root, 'rev-parse', 'HEAD');
  const parents = git(root, 'show', '-s', '--format=%P', sha).split(' ');
  assert.deepEqual(new Set(parents), new Set([left, right]));
  const cycles = JSON.parse(node(root, `import { readCycles } from './script/tdd-history.js'; console.log(JSON.stringify([...readCycles('${sha}')]));`));
  assert.deepEqual(new Set(cycles.flatMap(([, runs]) => runs.map((run) => run.eventId))), new Set([red.eventId, green.eventId]));
});

test('dos clones en la misma rama conservan ambas ejecuciones al integrarse', (t) => {
  const root = fixture(t);
  const left = `${root}/clone-one`;
  const right = `${root}/clone-two`;
  git(root, 'clone', '--no-local', root, left);
  git(root, 'clone', '--no-local', root, right);
  for (const clone of [left, right]) {
    git(clone, 'config', 'user.name', 'Autor de prueba');
    git(clone, 'config', 'user.email', 'author@example.invalid');
    git(clone, 'config', 'commit.gpgsign', 'false');
    git(clone, 'config', 'core.hooksPath', '.git/no-hooks');
  }
  const one = record(left);
  close(left, 'test: aporte desde el primer clon');
  const two = record(right, false);
  close(right, 'test: aporte desde el segundo clon');
  git(left, 'fetch', right, 'main');
  git(left, 'merge', '--no-ff', 'FETCH_HEAD', '-m', 'merge: integrar la misma rama');
  const sha = git(left, 'rev-parse', 'HEAD');
  const cycles = JSON.parse(node(left, `import { readCycles } from './script/tdd-history.js'; console.log(JSON.stringify([...readCycles('${sha}')]));`));
  assert.deepEqual(new Set(cycles.flatMap(([, runs]) => runs.map(run => run.eventId))),
    new Set([one.eventId, two.eventId]));
});

test('limpia el pendiente original después de confirmar desde HEAD separado', (t) => {
  const root = fixture(t);
  git(root, 'switch', '--detach');
  const context = JSON.parse(node(root, "import { executionContext } from './script/tdd-events.js'; console.log(JSON.stringify(executionContext()));"));
  const run = record(root);
  const sha = close(root, 'test: confirmar desde HEAD separado');
  assert.deepEqual(readdirSync(context.directory), []);
  const remaining = JSON.parse(node(root, `import { pendingRuns } from './script/tdd-events.js'; console.log(JSON.stringify(pendingRuns(${JSON.stringify(context)})));`));
  assert.deepEqual(remaining, []);
  const cycles = JSON.parse(node(root, `import { readCycles } from './script/tdd-history.js'; console.log(JSON.stringify([...readCycles('${sha}')]));`));
  assert.equal(cycles[0][1][0].eventId, run.eventId);
});

test('confirmar otra rama conserva las ejecuciones que todavía no tienen commit', (t) => {
  const root = fixture(t);
  const waiting = record(root, false);
  git(root, 'switch', '-c', 'feature/independent');
  record(root);
  close(root, 'test: confirmar otra rama');
  git(root, 'switch', 'main');
  assert.equal(pending(root)[0].eventId, waiting.eventId);
});

test('recupera los pendientes tras renombrar una rama conservando su identidad', (t) => {
  const root = fixture(t);
  const context = JSON.parse(node(root, "import { executionContext } from './script/tdd-events.js'; console.log(JSON.stringify(executionContext()));"));
  const run = record(root, false);
  git(root, 'branch', '-m', 'feature/renamed');
  assert.deepEqual(pending(root), []);
  execFileSync(process.execPath, ['script/tdd-events.js', 'recover', '--from', 'main'], { cwd: root });
  assert.equal(pending(root)[0].eventId, run.eventId);
  assert.equal(pending(root)[0].branch, 'main');
  assert.deepEqual(readdirSync(context.directory), []);
  close(root, 'test: confirmar tras renombrar');
  assert.deepEqual(pending(root), []);
});

test('reanudar una recuperación no duplica los pendientes ya copiados', (t) => {
  const root = fixture(t);
  const original = JSON.parse(node(root, "import { executionContext } from './script/tdd-events.js'; console.log(JSON.stringify(executionContext()));"));
  const run = record(root);
  git(root, 'branch', '-m', 'feature/renamed');
  const target = JSON.parse(node(root, "import { executionContext } from './script/tdd-events.js'; console.log(JSON.stringify(executionContext()));"));
  mkdirSync(target.directory, { recursive: true });
  copyFileSync(join(original.directory, `${run.eventId}.json`), join(target.directory, `${run.eventId}.json`));
  execFileSync(process.execPath, ['script/tdd-events.js', 'recover', '--from', 'main'], { cwd: root });
  assert.equal(pending(root).length, 1);
  assert.deepEqual(readdirSync(original.directory), []);
});

test('una recuperación con datos contradictorios conserva el origen', (t) => {
  const root = fixture(t);
  const original = JSON.parse(node(root, "import { executionContext } from './script/tdd-events.js'; console.log(JSON.stringify(executionContext()));"));
  const run = record(root);
  git(root, 'branch', '-m', 'feature/renamed');
  const target = JSON.parse(node(root, "import { executionContext } from './script/tdd-events.js'; console.log(JSON.stringify(executionContext()));"));
  mkdirSync(target.directory, { recursive: true });
  writeFileSync(join(target.directory, `${run.eventId}.json`), JSON.stringify({ ...run, coverage: 0, branch: 'main' }));
  assert.throws(() => execFileSync(process.execPath,
    ['script/tdd-events.js', 'recover', '--from', 'main'], { cwd: root, stdio: 'pipe' }));
  assert.ok(readdirSync(original.directory).includes(`${run.eventId}.json`));
  assert.equal(pending(root)[0].coverage, 0);
});

test('squash incluye las pruebas finales junto con los ciclos de la rama integrada', (t) => {
  const root = fixture(t);
  git(root, 'switch', '-c', 'feature/squash');
  record(root, false);
  close(root, 'test: registrar descuento');
  record(root);
  close(root, 'fix: aplicar descuento');
  git(root, 'switch', 'main');
  git(root, 'merge', '--squash', 'feature/squash');
  const integration = record(root);
  const sha = close(root, 'feat: integrar descuento');
  const cycles = JSON.parse(node(root, `import { readCycles } from './script/tdd-history.js'; console.log(JSON.stringify([...readCycles('${sha}')]));`));
  assert.equal(cycles.length, 1);
  assert.equal(cycles[0][1].length, 3);
  assert.ok(cycles[0][1].some(run => run.eventId === integration.eventId));
  assert.deepEqual(pending(root), []);
});

test('un rebase interactivo con autosquash conserva los UUID de ambos ciclos', (t) => {
  const root = fixture(t);
  git(root, 'switch', '-c', 'feature/autosquash');
  const red = record(root, false);
  close(root, 'test: registrar descuento');
  const green = record(root);
  close(root, 'fixup! test: registrar descuento');
  git(root, '-c', 'sequence.editor=true', '-c', 'core.editor=true', 'rebase', '-i', '--autosquash', 'main');
  const sha = git(root, 'rev-parse', 'HEAD');
  const cycles = JSON.parse(node(root, `import { readCycles } from './script/tdd-history.js'; console.log(JSON.stringify([...readCycles('${sha}')]));`));
  assert.equal(cycles.length, 1);
  assert.equal(cycles[0][0], sha);
  assert.deepEqual(new Set(cycles[0][1].map(run => run.eventId)), new Set([red.eventId, green.eventId]));
});
