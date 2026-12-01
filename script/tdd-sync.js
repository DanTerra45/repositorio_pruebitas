import { createHash, randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import process, { loadEnvFile } from 'node:process';
import console from 'node:console';
import { pathToFileURL, URL } from 'node:url';
import { executionContext, git, pendingRuns } from './tdd-events.js';
import { readCommitMetadata, readCycles, readGitGraph } from './tdd-history.js';
import { readRewrites } from './tdd-rewrites.js';

class TDDDeliveryError extends Error {
  constructor(status) {
    const conflict = status === 409 ? ' Revisa las asociaciones de UUID y SHA antes de reenviar.' : '';
    super(`La API TDD respondió ${status}.${conflict}`);
    this.status = status;
  }
}

function configuration() {
  if (existsSync('.env')) {
    loadEnvFile('.env');
  }
  const url = new URL(process.env.TDD_API_URL ?? 'http://localhost:3000/api/TDDCycles/events');
  const token = process.env.TDD_API_TOKEN;
  const repository = process.env.TDD_REPOSITORY;
  if (!token || !repository || !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    throw new Error('Configura TDD_API_TOKEN y TDD_REPOSITORY en .env.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw new Error('Usa una URL HTTPS sin credenciales; HTTP se admite en localhost.');
  }
  const [owner, repoName] = repository.split('/');
  return { url, token, owner, repoName };
}

function deliveryState(config) {
  const key = createHash('sha256').update(`${config.url}|${config.owner}/${config.repoName}`).digest('hex');
  const path = join(git('rev-parse', '--absolute-git-dir').trim(), 'tddlab', 'synced', `${key}.json`);
  // This cursor only avoids repeated delivery; the recorded cycles remain the source.
  let saved = { executions: [], commits: [], rewrites: [] };
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (Array.isArray(value?.executions) && value.executions.every(id => typeof id === 'string')
      && Array.isArray(value?.commits) && value.commits.every(id => typeof id === 'string')
      && (value.rewrites === undefined || (Array.isArray(value.rewrites) && value.rewrites.every(id => typeof id === 'string')))) {
      saved = { ...value, rewrites: value.rewrites ?? [] };
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) {
      throw error;
    }
  }
  return { path, executions: new Set(saved.executions), commits: new Set(saved.commits), rewrites: new Set(saved.rewrites) };
}

function* batches(values, maxCount) {
  let batch = [];
  let bytes = 0;
  for (const value of values) {
    const size = Buffer.byteLength(JSON.stringify(value), 'utf8') + 1;
    if (batch.length && (batch.length === maxCount || bytes + size > 60 * 1024)) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(value);
    bytes += size;
  }
  if (batch.length) {
    yield batch;
  }
}

function acknowledge(state, executions, commits) {
  executions.forEach((run) => state.executions.add(run.eventId));
  commits.forEach((commit) => state.commits.add(commit.sha));
  mkdirSync(dirname(state.path), { recursive: true });
  const temporary = `${state.path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify({ executions: [...state.executions], commits: [...state.commits], rewrites: [...state.rewrites] }));
  renameSync(temporary, state.path);
}

async function send(config, state, executions, commits) {
  const response = await globalThis.fetch(config.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.token}` },
    body: JSON.stringify({ owner: config.owner, repoName: config.repoName, executions, commits }),
    signal: globalThis.AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    throw new TDDDeliveryError(response.status);
  }
  acknowledge(state, executions, commits);
}

async function synchronizeRewrites(config, state) {
  const pending = readRewrites().filter(operation => !state.rewrites.has(operation.id));
  const count = pending.length;
  while (pending.length) {
    let progress = false;
    let conflict;
    for (const operation of [...pending]) {
      if (operation.after.some(id => pending.some(previous => previous.id === id))) {
        continue;
      }
      try {
        const executions = operation.executions.filter(run => !state.executions.has(run.eventId));
        for (const batch of batches(executions, 100)) {
          await send(config, state, batch, []);
        }
        for (const commit of [...operation.sources, ...operation.commits]) {
          await send(config, state, [], [commit]);
        }
        state.rewrites.add(operation.id);
        acknowledge(state, [], []);
        pending.splice(pending.indexOf(operation), 1);
        progress = true;
      } catch (error) {
        if (!(error instanceof TDDDeliveryError) || error.status !== 409) {
          throw error;
        }
        conflict = error;
      }
    }
    if (!progress) {
      throw conflict ?? new Error('Las reescrituras pendientes tienen dependencias sin resolver.');
    }
  }
  return count;
}

export async function synchronize(context = executionContext()) {
  try {
    const config = configuration();
    const state = deliveryState(config);
    const rewritten = await synchronizeRewrites(config, state);
    const ref = git('rev-parse', 'HEAD').trim();
    const cycles = readCycles(ref);
    const runs = new Map([...cycles.values()].flat().concat(pendingRuns(context)).map((run) => [run.eventId, run]));
    const executions = [...runs.values()].filter((run) => !state.executions.has(run.eventId));
    for (const batch of batches(executions, 100)) {
      await send(config, state, batch, []);
    }
    const descriptions = [...cycles].map(([sha, cycleRuns]) => ({ sha, runs: cycleRuns }));
    const commits = readGitGraph(ref, descriptions, Infinity).reverse()
      .filter((node) => !state.commits.has(node.sha));
    for (let offset = 0; offset < commits.length; offset += 20) {
      const batch = commits.slice(offset, offset + 20).map((node) => {
        const metadata = readCommitMetadata(node.sha);
        return {
          sha: node.sha, parents: node.parents, timestamp: metadata.timestamp,
          message: metadata.message, stats: metadata.stats,
          branch: node.historyBranch,
          executionIds: (cycles.get(node.sha) ?? []).map((run) => run.eventId),
        };
      });
      for (const chunk of batches(batch, 20)) {
        await send(config, state, [], chunk);
      }
    }
    console.log(`TDD sincronizado: ${executions.length} ejecuciones, ${commits.length} commits y ${rewritten} reescrituras.`);
    return true;
  } catch (error) {
    console.warn(`TDD pendiente de sincronización: ${error.message} Corrige la causa y ejecuta npm run tdd:sync.`);
    return false;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const success = await synchronize();
  if (!success && !process.argv.includes('--hook')) {
    process.exitCode = 1;
  }
}
