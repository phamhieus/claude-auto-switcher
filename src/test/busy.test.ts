import { strict as assert } from 'assert';
import * as fs from 'fs';
import { after, test } from 'node:test';
import * as os from 'os';
import * as path from 'path';
import { BusySessions, IDLE_AFTER_MS, turnState } from '../busy';

const cwd = 'd:\\demo';
const assistant = (stop: string | null, extra: object = {}) =>
  JSON.stringify({ type: 'assistant', cwd, message: { role: 'assistant', stop_reason: stop, content: [{ type: 'text', text: 'x' }] }, ...extra });
const user = (content: unknown, extra: object = {}) => JSON.stringify({ type: 'user', cwd, message: { role: 'user', content }, ...extra });
const toolResult = user([{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]);
const system = JSON.stringify({ type: 'system', subtype: 'stop_hook_summary', cwd });
const record = JSON.stringify({ type: 'api-request-route', provider: 'x' });
const state = (...lines: string[]) => turnState(lines.join('\n') + '\n')?.state;

test('turnState: working mid-turn, idle once the turn ended', () => {
  assert.equal(state(user('do it'), assistant('end_turn')), 'idle');
  assert.equal(state(assistant('stop_sequence')), 'idle');
  assert.equal(state(assistant('refusal')), 'idle');
  // A tool call: running, or waiting for permission. A tool result or a prompt: waiting for the model.
  assert.equal(state(assistant('tool_use')), 'working');
  assert.equal(state(assistant('tool_use'), toolResult), 'working');
  assert.equal(state(assistant('end_turn'), user('next')), 'working');
  assert.equal(state(assistant('end_turn'), user([{ type: 'text', text: '<ide_opened_file>a.ts</ide_opened_file>' }, { type: 'text', text: 'fix' }])), 'working');
  assert.equal(state(assistant('end_turn'), user('<task-notification><task-id>b1</task-id></task-notification>')), 'working');
  assert.equal(state(assistant(null)), 'working'); // still streaming
  // Ends of a turn other than an answer.
  assert.equal(state(toolResult, assistant('stop_sequence', { isApiErrorMessage: true })), 'idle'); // a usage limit
  assert.equal(state(assistant('tool_use'), user([{ type: 'text', text: '[Request interrupted by user]' }])), 'idle');
  assert.equal(
    state(assistant('tool_use'), user([{ type: 'tool_result', tool_use_id: 't1', content: 'no', is_error: true }, { type: 'text', text: '[Request interrupted by user for tool use]' }])),
    'idle',
  );
});

test('turnState: lines that neither start nor end a turn are skipped', () => {
  const ended = assistant('end_turn');
  assert.equal(state(ended, system, record), 'idle');
  assert.equal(state(ended, user('[Image: original 100x100]', { isMeta: true })), 'idle');
  assert.equal(state(ended, user('<command-name>/model</command-name>'), user('<local-command-stdout>Set model</local-command-stdout>')), 'idle');
  assert.equal(state(ended, user('summary of the conversation', { isCompactSummary: true })), 'idle');
  assert.equal(state(ended, assistant('tool_use', { isSidechain: true })), 'idle');
  // The first line of a tail is cut; with no whole message there is no answer.
  assert.equal(turnState('"stop_reason":"tool_use"}}\n' + record + '\n'), undefined);
  assert.equal(turnState('half a line')?.state, undefined);
  assert.deepEqual(turnState(assistant('tool_use')), { state: 'working', cwd });
});

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-acct-busy-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

test('BusySessions: working sessions of this window, not quiet or finished ones', async () => {
  const project = path.join(root, 'd--demo');
  fs.mkdirSync(project, { recursive: true });
  const now = Date.now();
  const write = (name: string, lines: string[], ageMs = 0) => {
    const file = path.join(project, `${name}.jsonl`);
    fs.writeFileSync(file, lines.join('\n') + '\n');
    const t = new Date(now - ageMs);
    fs.utimesSync(file, t, t);
    return file;
  };
  const busy = write('busy', [user('go'), assistant('tool_use')]);
  write('done', [user('go'), assistant('end_turn')]);
  // Stopped mid-turn long ago: closed or crashed, not working.
  write('dead', [user('go'), assistant('tool_use'), toolResult], IDLE_AFTER_MS + 60_000);
  // Quiet itself, but a subagent of it writes: waiting for the subagent's result.
  const waiting = write('waiting', [user('go'), assistant('tool_use')], IDLE_AFTER_MS + 60_000);
  fs.mkdirSync(path.join(project, 'waiting', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(project, 'waiting', 'subagents', 'agent-a1.jsonl'), assistant('tool_use') + '\n');
  // Another window's session.
  write('elsewhere', [JSON.stringify({ type: 'assistant', cwd: 'e:\\other', message: { stop_reason: 'tool_use' } })]);

  const sessions = new BusySessions(root);
  const owns = (c: string | undefined) => c === undefined || c === cwd;
  assert.deepEqual((await sessions.working(owns, now)).sort(), [busy, waiting].sort());

  // The busy one finishes its turn: read again because it changed.
  fs.appendFileSync(busy, toolResult + '\n' + assistant('end_turn') + '\n');
  assert.deepEqual(await sessions.working(owns, Date.now()), [waiting]);
  assert.deepEqual(await new BusySessions(path.join(root, 'missing')).working(owns), []);
});
