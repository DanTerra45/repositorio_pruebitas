import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import process from 'node:process';
import console from 'node:console';
import { currentBranch, git } from './tdd-events.js';
import { readCommitMetadata, readCycles } from './tdd-history.js';

const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const dataDirectory = () => join(git('rev-parse', '--absolute-git-dir').trim(), 'tddlab');

function collectCycles(refs) {
  const cycles = new Map();
  if (refs.length) {
    const tips = git('merge-base', '--independent', ...refs).trim().split('\n');
    for (const tip of tips) {
      for (const [commit, runs] of readCycles(tip)) {
        cycles.set(commit, runs);
      }
    }
  }
  return cycles;
}

function payload(commit, cycles) {
  const { parents, message, timestamp, stats } = readCommitMetadata(commit);
  return { sha: commit, parents, message, timestamp, stats, branch: currentBranch(),
    executionIds: (cycles.get(commit) ?? []).map(run => run.eventId) };
}

export function captureRewrite(changes, id = randomUUID()) {
  if (!uuid.test(id) || changes.some(change => !sha.test(change.from) || !sha.test(change.to))) {
    throw new Error('La reescritura contiene identificadores Git inválidos.');
  }
  const rewritten = changes.filter(change => change.from !== change.to);
  if (!rewritten.length) {
    return;
  }
  const from = [...new Set(rewritten.map(change => change.from))];
  const to = [...new Set(rewritten.map(change => change.to))];
  const sources = collectCycles(from);
  const targets = collectCycles(to);
  const originalByEvent = new Map([...sources].flatMap(([commit, runs]) =>
    runs.map(run => [run.eventId, commit])));
  const predecessors = new Map(to.map(commit => [commit,
    new Set(rewritten.filter(change => change.to === commit).map(change => change.from))]));
  // Splitting a commit can introduce its files before the final rewritten SHA.
  for (const [commit, runs] of targets) {
    const previous = runs.map(run => originalByEvent.get(run.eventId)).filter(Boolean);
    if (previous.length) {
      const values = predecessors.get(commit) ?? new Set();
      previous.forEach(value => values.add(value));
      predecessors.set(commit, values);
    }
  }
  const commits = [...predecessors].map(([commit, previous]) => ({
    ...payload(commit, targets), rewrite: { id, from: [...previous].filter(value => value !== commit).sort() },
  })).filter(commit => commit.rewrite.from.length);
  const originalCommits = [...new Set([...from, ...commits.flatMap(commit => commit.rewrite.from)])];
  const executions = [...new Map([...originalCommits.map(commit => sources.get(commit) ?? []),
    ...commits.map(commit => targets.get(commit.sha) ?? [])].flat().map(run => [run.eventId, run])).values()];
  const after = readRewrites().filter(operation =>
    operation.commits.some(commit => originalCommits.includes(commit.sha))).map(operation => operation.id);
  const directory = join(dataDirectory(), 'rewrites');
  mkdirSync(directory, { recursive: true });
  const file = join(directory, `${id}.json`);
  const temporary = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify({ id, after, executions,
    sources: originalCommits.map(commit => ({ ...payload(commit, sources), executionIds: [] })), commits }));
  renameSync(temporary, file);
}

export function captureSquash() {
  const planPath = join(dataDirectory(), 'squash-plan.json');
  if (!existsSync(planPath)) {
    return;
  }
  const plan = JSON.parse(readFileSync(planPath, 'utf8'));
  const head = git('rev-parse', 'HEAD').trim();
  if (git('rev-parse', `${head}^{tree}`).trim() !== plan.tree
    || git('rev-parse', `${head}^`).trim() !== plan.parent) {
    throw new Error('El plan de squash no corresponde al commit actual.');
  }
  captureRewrite(plan.from.map(from => ({ from, to: head })), plan.id);
  rmSync(planPath);
}

export function readRewrites() {
  const directory = join(dataDirectory(), 'rewrites');
  if (!existsSync(directory)) {
    return [];
  }
  const operations = [];
  for (const name of readdirSync(directory).sort()) {
    if (!name.endsWith('.json') || !uuid.test(name.slice(0, -5))) {
      continue;
    }
    const file = join(directory, name);
    try {
      operations.push({ ...JSON.parse(readFileSync(file, 'utf8')), file });
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    }
  }
  return operations;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv[2] === 'squash') {
      captureSquash();
    } else if (process.argv[2] === 'capture') {
      const changes = readFileSync(0, 'utf8').trim().split('\n').filter(Boolean)
        .map(line => { const [from, to] = line.split(' '); return { from, to }; });
      captureRewrite(changes);
    }
  } catch (error) {
    console.warn(`TDD: no se pudo registrar la reescritura: ${error.message}`);
    process.exitCode = 1;
  }
}
