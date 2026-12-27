import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

// Load the daemon in an isolated process. Its module-level log root uses os.homedir().
function sample(t, entries, { now = Date.now(), age = 0 } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-stats-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  if (entries) {
    const file = path.join(home, '.gemini', 'antigravity', 'brain', 'test', '.system_generated', 'logs', 'transcript.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
    const when = new Date(now - age);
    fs.utimesSync(file, when, when);
  }
  const script = `
    import { readTokenUsageSummary, readAgentTelemetry } from './src/daemon.mjs';
    import os from 'node:os';
    if (os.homedir() !== process.env.HOME) throw new Error('test home unavailable');
    Date.now = () => ${now};
    console.log(JSON.stringify({ usage: readTokenUsageSummary(), ops: readAgentTelemetry() }));
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, HOME: home, TZ: 'America/New_York' },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('week total, requests, costs and bars use the same seven local dates across DST', t => {
  const now = Date.parse('2026-03-10T12:00:00-04:00');
  const rows = [
    ['2026-03-03T23:59:59-05:00', 8_000_000],
    ['2026-03-04T00:00:00-05:00', 1_000_000],
    ['2026-03-08T01:59:59-05:00', 2_000_000],
    ['2026-03-10T00:00:00-04:00', 3_000_000],
    ['2026-03-10T11:00:00-04:00', 4_000_000],
    ['2026-03-11T12:00:00-04:00', 5_000_000],
  ].map(([created_at, input_tokens]) => ({ type: 'PLANNER_RESPONSE', created_at, input_tokens }));
  const { usage } = sample(t, rows, { now });
  assert.deepEqual(usage.daily7d.map(d => d.label), ['03-04', '03-05', '03-06', '03-07', '03-08', '03-09', '03-10']);
  assert.deepEqual(usage.daily7d.map(d => d.allTokens), [1_000_000, 0, 0, 0, 2_000_000, 0, 7_000_000]);
  assert.equal(usage.window7d.allTokens, 10_000_000);
  assert.equal(usage.window7d.requests, 4);
  assert.equal(usage.today.allTokens, 7_000_000);
  assert.equal(usage.window5h.realTokens, 4_000_000);
  assert.equal(usage.cost.window7dUsd, usage.daily7d.reduce((sum, d) => sum + d.costUsd, 0));
});

test('empty history has no live channels, placeholder model or fabricated files', t => {
  const { ops } = sample(t, null);
  assert.equal(ops.kpi.activeAgents, 0);
  assert.equal(ops.kpi.model, '');
  assert.deepEqual(ops.sources, []);
  assert.deepEqual(ops.events, []);
  assert.equal(ops.roster.length, 12);
  assert.ok(ops.roster.every(r => r.state === 'idle'));
});

const events = [
  { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', arguments: { Path: '/tmp/foo.mjs' } }] },
  { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'edit_file', arguments: { Path: '/tmp/foo.mjs' } }] },
  { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'browser_open' }] },
];

test('OPS shows observed source counts and latest activity, not every past tool as running', t => {
  const { ops } = sample(t, events);
  assert.deepEqual(ops.sources.map(s => [s.name, s.calls]), [['foo.mjs', 2], ['browser_open', 1]]);
  assert.ok(ops.sources.every(s => !('progress' in s)));
  assert.equal(ops.kpi.toolCallsCount, 3);
  assert.deepEqual(ops.roster.filter(r => r.state !== 'idle').map(r => r.name), ['Browser']);
  assert.equal(ops.kpi.activeAgents, 1);
});

test('stale transcripts preserve historical sources without live activity', t => {
  const { ops } = sample(t, events, { age: 60_000 });
  assert.equal(ops.state, 'idle');
  assert.equal(ops.kpi.activeAgents, 0);
  assert.equal(ops.events.length, 3);
});

test('a new user prompt does not reactivate past tool calls', t => {
  const { ops } = sample(t, [...events, { type: 'USER_INPUT' }]);
  assert.deepEqual(ops.roster.filter(r => r.state !== 'idle').map(r => r.name), ['Planner']);
});

test('touching an old log does not revive old activity', t => {
  const { ops } = sample(t, [{ ...events[0], created_at: '2024-01-01T12:34:56Z' }]);
  assert.equal(ops.kpi.activeAgents, 0);
  assert.equal(ops.state, 'idle');
});

test('a completed response never inherits a previous command as currently running', t => {
  const { ops } = sample(t, [...events, { type: 'PLANNER_RESPONSE', content: 'Done', step_index: 0 }]);
  assert.equal(ops.kpi.totalSteps, 0);
  assert.equal(ops.state, 'thinking');
  assert.deepEqual(ops.roster.filter(r => r.state !== 'idle').map(r => r.name), ['Planner']);
});

test('repeated basenames in separate directories retain distinct call counts', t => {
  const { ops } = sample(t, [...events, { type: 'PLANNER_RESPONSE', tool_calls: [
    { name: 'read_file', arguments: { Path: '/another/foo.mjs' } },
  ] }]);
  const files = ops.sources.filter(s => s.name === 'foo.mjs');
  assert.deepEqual(files.map(s => s.calls), [2, 1]);
  assert.notEqual(files[0].id, files[1].id);
});
