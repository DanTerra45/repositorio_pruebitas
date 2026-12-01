import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, git, node, record, close } from './helpers.mjs';

function capture(root, from, to) {
  node(root, `import { captureRewrite } from './script/tdd-rewrites.js'; captureRewrite([{from:'${from}',to:'${to}'}]);`);
}
function recorded(root) {
  return JSON.parse(node(root, "import { readRewrites } from './script/tdd-rewrites.js'; console.log(JSON.stringify(readRewrites()));"));
}

test('amend registra las versiones anterior y nueva con el mismo UUID de ejecución', (t) => {
  const root = fixture(t);
  const run = record(root);
  const original = close(root, 'test: registrar ciclo');
  git(root, 'commit', '--amend', '-m', 'test: corregir el título');
  const updated = git(root, 'rev-parse', 'HEAD');
  capture(root, original, updated);
  const [operation] = recorded(root);
  assert.equal(operation.executions[0].eventId, run.eventId);
  assert.equal(operation.sources[0].sha, original);
  assert.deepEqual(operation.sources[0].executionIds, []);
  assert.equal(operation.commits[0].sha, updated);
  assert.deepEqual(operation.commits[0].rewrite.from, [original]);
});

test('dos reescrituras offline conservan el orden causal aunque vuelva un SHA anterior', (t) => {
  const root = fixture(t);
  record(root);
  const original = close(root, 'test: registrar ciclo');
  git(root, 'commit', '--amend', '-m', 'test: segunda versión');
  const updated = git(root, 'rev-parse', 'HEAD');
  capture(root, original, updated);
  const first = recorded(root)[0];
  git(root, 'reset', '--hard', original);
  capture(root, updated, original);
  const second = recorded(root).find(operation => operation.id !== first.id);
  assert.ok(second.after.includes(first.id));
  assert.equal(second.commits[0].sha, original);
});

test('el aviso parcial de autosquash incluye también el ciclo del primer commit', (t) => {
  const root = fixture(t);
  const base = git(root, 'rev-parse', 'HEAD');
  const red = record(root, false);
  const first = close(root, 'test: registrar ciclo rojo');
  const green = record(root);
  const second = close(root, 'fixup! test: registrar ciclo rojo');
  git(root, 'reset', '--soft', base);
  git(root, 'commit', '-m', 'test: ciclo agrupado');
  const combined = git(root, 'rev-parse', 'HEAD');
  capture(root, second, combined);
  const [operation] = recorded(root);
  assert.deepEqual(new Set(operation.commits[0].rewrite.from), new Set([first, second]));
  assert.deepEqual(new Set(operation.executions.map(run => run.eventId)), new Set([red.eventId, green.eventId]));
});

test('squash registra su procedencia y la prueba final de integración', (t) => {
  const root = fixture(t);
  git(root, 'switch', '-c', 'feature/squash');
  record(root, false);
  const first = close(root, 'test: registrar ciclo rojo');
  record(root);
  const second = close(root, 'fix: completar ciclo verde');
  git(root, 'switch', 'main');
  git(root, 'merge', '--squash', 'feature/squash');
  const integration = record(root);
  const combined = close(root, 'feat: integrar funcionalidad');
  node(root, "import { captureSquash } from './script/tdd-rewrites.js'; captureSquash();");
  const [operation] = recorded(root);
  assert.equal(operation.commits[0].sha, combined);
  assert.deepEqual(new Set(operation.commits[0].rewrite.from), new Set([first, second]));
  assert.equal(operation.executions.length, 3);
  assert.ok(operation.executions.some(run => run.eventId === integration.eventId));
});
