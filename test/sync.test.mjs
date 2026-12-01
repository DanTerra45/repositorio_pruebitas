import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, readdirSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture, git, node, record, pending, close } from './helpers.mjs';

const execute = promisify(execFile);
const source = fileURLToPath(new URL('../', import.meta.url));

async function endpoint(t) {
  const requests = [];
  const endpoint = { status: 200, requests };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    requests.push({ token: req.headers.authorization, body: JSON.parse(raw.toString()), bytes: raw.length });
    if (endpoint.dropNextResponse) {
      endpoint.dropNextResponse = false;
      res.destroy();
      return;
    }
    const status = endpoint.maxBytes && raw.length > endpoint.maxBytes ? 413
      : endpoint.failRequest === requests.length ? 503 : endpoint.status;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  endpoint.url = `http://127.0.0.1:${server.address().port}/events`;
  return endpoint;
}

function environment(api) {
  return { ...process.env, TDD_API_URL: api.url, TDD_API_TOKEN: 'local-test-token', TDD_REPOSITORY: 'example/exercise' };
}
function sync(root, api) {
  return execute(process.execPath, ['script/tdd-sync.js'], { cwd: root, env: environment(api) });
}

test('envía UUID, SHA y padres y evita reenviar lo ya confirmado', async (t) => {
  const root = fixture(t);
  const api = await endpoint(t);
  git(root, 'switch', '-c', 'feature/discount');
  const run = record(root, false);
  const sha = close(root, 'test: registrar descuento');
  await sync(root, api);
  const executions = api.requests.flatMap(request => request.body.executions);
  const commit = api.requests.flatMap(request => request.body.commits).find(commit => commit.sha === sha);
  assert.equal(executions[0].eventId, run.eventId);
  assert.equal(executions[0].branch, 'feature/discount');
  assert.equal(executions[0].numPassedTests, 0);
  assert.equal(executions[0].success, false);
  assert.deepEqual(commit.executionIds, [run.eventId]);
  assert.equal(commit.parents.length, 1);
  assert.ok(api.requests.every(request => request.token === 'Bearer local-test-token'));
  const count = api.requests.length;
  await sync(root, api);
  assert.equal(api.requests.length, count);
  const directory = join(root, '.git', 'tddlab', 'synced');
  assert.ok(readdirSync(directory).every(name => !readFileSync(join(directory, name), 'utf8').includes('local-test-token')));
});

test('conserva pendientes durante una caída y permite reintentar', async (t) => {
  const root = fixture(t);
  const api = await endpoint(t);
  const run = record(root);
  api.status = 503;
  await assert.rejects(sync(root, api), error => error.code === 1);
  assert.equal(pending(root)[0].eventId, run.eventId);
  api.status = 200;
  await sync(root, api);
  assert.ok(api.requests.at(1).body.executions.some(execution => execution.eventId === run.eventId));
  assert.equal(pending(root).length, 1);
});

test('divide ejecuciones en lotes que admite el backend', async (t) => {
  const root = fixture(t);
  const api = await endpoint(t);
  node(root, "import { randomUUID } from 'node:crypto'; import { recordExecution } from './script/tdd-events.js'; for(let i=0;i<105;i++) recordExecution({eventId:randomUUID(), numPassedTests:1, failedTests:0, numTotalTests:1, timestamp:Date.now(), success:true, coverage:100});");
  await sync(root, api);
  assert.deepEqual(api.requests.filter(request => request.body.executions.length)
    .map(request => request.body.executions.length), [100, 5]);
});

test('el hook de merge envía el nodo nuevo con sus dos padres', async (t) => {
  const root = fixture(t);
  const api = await endpoint(t);
  const base = git(root, 'rev-parse', 'HEAD');
  git(root, 'switch', '-c', 'feature/one');
  record(root);
  const one = close(root, 'test: primera rama');
  git(root, 'switch', '-c', 'feature/two', base);
  record(root);
  const two = close(root, 'test: segunda rama');
  writeFileSync(join(root, '.git', 'hooks', 'post-merge'),
    `#!/bin/sh\n${readFileSync(join(source, '.husky', 'post-merge'), 'utf8')}`, { mode: 0o755 });
  git(root, 'config', 'core.hooksPath', '.git/hooks');
  await execute('git', ['merge', '--no-ff', 'feature/one', '-m', 'merge: integrar ramas'], {
    cwd: root, env: environment(api),
  });
  const sha = git(root, 'rev-parse', 'HEAD');
  const merged = api.requests.flatMap(request => request.body.commits).find(commit => commit.sha === sha);
  assert.deepEqual(new Set(merged.parents), new Set([one, two]));
});

test('un fallo de sincronización no altera el resultado fallido de Jest', async (t) => {
  const root = fixture(t);
  const api = await endpoint(t);
  api.status = 503;
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'bin', 'jest'), `#!/usr/bin/env node
import fs from 'node:fs';
const target = process.argv.find(arg => arg.startsWith('--outputFile=')).slice('--outputFile='.length);
fs.writeFileSync(target, JSON.stringify({ numPassedTests:0, numFailedTests:1, numTotalTests:1,
  startTime:Date.now(), success:false, coverageMap:{} }));
process.exitCode = 1;
`, { mode: 0o755 });
  symlinkSync(join(source, 'node_modules'), join(root, 'node_modules'), 'dir');
  await assert.rejects(execute(process.execPath, ['script/tddScript.js'], {
    cwd: root, env: { ...environment(api), PATH: `${join(root, 'bin')}${delimiter}${process.env.PATH}` },
  }), error => error.code === 1);
  assert.equal(pending(root)[0].success, false);
  assert.equal(pending(root)[0].failedTests, 1);
  assert.equal(pending(root)[0].coverage, null);
});

test('reenvía el mismo UUID si se pierde la respuesta de confirmación', async (t) => {
  const root = fixture(t);
  const api = await endpoint(t);
  const run = record(root);
  api.dropNextResponse = true;
  await assert.rejects(sync(root, api), error => error.code === 1);
  await sync(root, api);
  assert.equal(api.requests[0].body.executions[0].eventId, run.eventId);
  assert.equal(api.requests[1].body.executions[0].eventId, run.eventId);
});

test('retoma un envío parcial sin repetir el primer lote confirmado', async (t) => {
  const root = fixture(t);
  const api = await endpoint(t);
  node(root, "import { randomUUID } from 'node:crypto'; import { recordExecution } from './script/tdd-events.js'; for(let i=0;i<105;i++) recordExecution({eventId:randomUUID(), numPassedTests:1, failedTests:0, numTotalTests:1, timestamp:Date.now(), success:true, coverage:100});");
  api.failRequest = 2;
  await assert.rejects(sync(root, api), error => error.code === 1);
  await sync(root, api);
  assert.deepEqual(api.requests.filter(request => request.body.executions.length)
    .map(request => request.body.executions.length), [100, 5, 5]);
});

test('recupera las confirmaciones si el cursor local está corrupto', async (t) => {
  const root = fixture(t);
  const api = await endpoint(t);
  const run = record(root);
  await sync(root, api);
  const directory = join(root, '.git', 'tddlab', 'synced');
  for (const name of readdirSync(directory)) writeFileSync(join(directory, name), '{incomplete');
  await sync(root, api);
  assert.equal(api.requests.filter(request => request.body.executions.some(item => item.eventId === run.eventId)).length, 2);
});

test('un destino nuevo recibe los datos aunque el anterior ya los haya confirmado', async (t) => {
  const root = fixture(t);
  const first = await endpoint(t);
  const second = await endpoint(t);
  const run = record(root);
  await sync(root, first);
  await sync(root, second);
  assert.equal(second.requests[0].body.executions[0].eventId, run.eventId);
});

test('limita los lotes por bytes cuando hay mensajes UTF-8 largos', async (t) => {
  const root = fixture(t);
  const api = await endpoint(t);
  api.maxBytes = 100 * 1024;
  for (let i = 0; i < 8; i++) {
    git(root, 'commit', '--allow-empty', '-m', `test: mensaje extenso ${i}\n\n${'界'.repeat(8000)}`);
  }
  await sync(root, api);
  assert.ok(api.requests.every(request => request.bytes <= api.maxBytes));
  assert.equal(api.requests.flatMap(request => request.body.commits).length, 9);
});

test('al cambiar de rama durante Jest conserva la rama de la ejecución y el contexto del commit', async (t) => {
  const root = fixture(t);
  const api = await endpoint(t);
  const context = JSON.parse(node(root, "import { executionContext } from './script/tdd-events.js'; console.log(JSON.stringify(executionContext()));"));
  git(root, 'switch', '-c', 'feature/next');
  node(root, `import { recordExecution } from './script/tdd-events.js'; import { randomUUID } from 'node:crypto'; recordExecution({eventId:randomUUID(),numPassedTests:1,failedTests:0,numTotalTests:1,timestamp:Date.now(),success:true,coverage:100}, ${JSON.stringify(context)});`);
  const sha = git(root, 'rev-parse', 'HEAD');
  await execute(process.execPath, ['--input-type=module', '-e', `import { synchronize } from './script/tdd-sync.js'; if(!await synchronize(${JSON.stringify(context)})) process.exitCode=1;`], {cwd:root,env:environment(api)});
  assert.equal(api.requests[0].body.executions[0].branch, 'main');
  const metadata = api.requests.flatMap(request => request.body.commits).find(commit => commit.sha === sha);
  assert.equal(metadata.branch, 'feature/next');
});

test('el registro de reescrituras se confirma por destino y se conserva para reintentos', async (t) => {
  const root = fixture(t);
  const first = await endpoint(t);
  const second = await endpoint(t);
  record(root);
  const original = close(root, 'test: registrar ciclo');
  git(root, 'commit', '--amend', '-m', 'test: segunda versión');
  const updated = git(root, 'rev-parse', 'HEAD');
  node(root, `import { captureRewrite } from './script/tdd-rewrites.js'; captureRewrite([{from:'${original}',to:'${updated}'}]);`);
  await sync(root, first);
  const changes = api => api.requests.flatMap(request => request.body.commits).filter(commit => commit.rewrite);
  const id = changes(first)[0].rewrite.id;
  const count = first.requests.length;
  await sync(root, first);
  assert.equal(first.requests.length, count);
  await sync(root, second);
  assert.equal(changes(second)[0].rewrite.id, id);
  assert.equal(JSON.parse(node(root, "import { readRewrites } from './script/tdd-rewrites.js'; console.log(JSON.stringify(readRewrites()));")).length, 1);
});

test('perder el cursor reenvía la misma operación de reescritura', async (t) => {
  const root = fixture(t);
  const api = await endpoint(t);
  record(root);
  const original = close(root, 'test: registrar ciclo');
  git(root, 'commit', '--amend', '-m', 'test: segunda versión');
  const updated = git(root, 'rev-parse', 'HEAD');
  node(root, `import { captureRewrite } from './script/tdd-rewrites.js'; captureRewrite([{from:'${original}',to:'${updated}'}]);`);
  await sync(root, api);
  const directory = join(root, '.git', 'tddlab', 'synced');
  for (const file of readdirSync(directory)) writeFileSync(join(directory, file), '{incomplete');
  await sync(root, api);
  const changes = api.requests.flatMap(request => request.body.commits).filter(commit => commit.rewrite);
  assert.equal(changes.length, 2);
  assert.equal(changes[0].rewrite.id, changes[1].rewrite.id);
});
