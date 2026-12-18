import { strict as assert } from 'assert';
import { test } from 'node:test';
import {
  DENIED,
  esc,
  hookOutput,
  hookSettings,
  permissionButtons,
  permissionChoices,
  permissionHtml,
  permissionRich,
  PromptRelay,
  questionButtons,
  questionHtml,
  questionRich,
  readQuestions,
  suggestionLabel,
  toolTitle,
  withAnswers,
} from '../telegramPrompts';
import { InlineButton, PROMPTS_KEY_VAR, PROMPTS_VAR, pluginWithVsCodePrompts } from '../telegramSetup';

const bash = {
  hook_event_name: 'PermissionRequest',
  tool_name: 'Bash',
  tool_input: { command: 'npm test', description: 'Run the tests' },
  permission_suggestions: [
    { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], behavior: 'allow', destination: 'localSettings' },
    { type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'deny', destination: 'session' },
  ],
};
const artifact = {
  hook_event_name: 'PermissionRequest',
  tool_name: 'mcp__claude-artifacts__read_shared_artifact',
  tool_input: { slug: 'cdf662c9', limit: 5 },
  permission_suggestions: [],
  mcp_server: { name: 'claude-artifacts', source: 'dynamic' },
};
const ask = (questions: unknown[]) => ({ hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion', tool_input: { questions } });
const color = { question: 'Which color?', header: 'Color', options: [{ label: 'Red', preview: '+-----+\n| <R> |\n+-----+' }, { label: 'Blue', description: 'Calm' }, { label: 'Green' }], multiSelect: false };
const sizes = { question: 'Which sizes?', header: 'Sizes', options: [{ label: 'S' }, { label: 'M' }, { label: 'L' }], multiSelect: true };

// ------------------------------------------------------------------ choices and messages

test('a prompt Claude Code relayed offers Yes, each way of saying yes it suggests, and No, all answered by the hook', () => {
  const choices = permissionChoices(bash, true);
  assert.deepEqual(
    choices.map((c) => c.label),
    ['Yes', "Yes, and don't ask again for Bash(npm test:*) in this project", 'No'],
  );
  assert.deepEqual(choices[0].answer, { behavior: 'allow' });
  assert.deepEqual(choices[1].answer, { behavior: 'allow', updatedPermissions: [bash.permission_suggestions[0]] });
  assert.deepEqual(choices[2].answer, { behavior: 'deny', message: DENIED });
});

test('a prompt Claude Code did not relay (a hook may not allow it) gets Yes typed into the terminal, and No from the hook', () => {
  const choices = permissionChoices(artifact, false);
  assert.deepEqual(choices, [
    { label: 'Yes', answer: { keys: '1' } },
    { label: 'No', answer: { behavior: 'deny', message: DENIED } },
  ]);
  // ExitPlanMode is allowed by the hook with its input handed back, relayed or not.
  const plan = permissionChoices({ tool_name: 'ExitPlanMode', tool_input: { plan: 'x' } }, false);
  assert.deepEqual(plan[0].answer, { behavior: 'allow', updatedInput: { plan: 'x' } });
});

test('the options Claude Code suggests read as the terminal shows them', () => {
  assert.equal(suggestionLabel({ type: 'setMode', mode: 'acceptEdits', destination: 'session' }), 'Yes, and allow all edits this session');
  assert.equal(suggestionLabel({ type: 'addDirectories', directories: ['D:\\work'], destination: 'session' }), 'Yes, and allow access to D:\\work this session');
  assert.equal(suggestionLabel({ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'WebFetch', ruleContent: 'domain:example.com' }], destination: 'userSettings' }), "Yes, and don't ask again for WebFetch(domain:example.com) in every project");
  assert.equal(suggestionLabel({ type: 'removeRules', behavior: 'allow' }), undefined);
});

test('a permission prompt on Telegram: the tool, what it is for, its input, and the choices when there are more than two', () => {
  assert.equal(toolTitle(artifact), 'claude-artifacts › read_shared_artifact');
  assert.equal(toolTitle({ tool_name: 'Bash' }), 'Bash');
  const html = permissionHtml({ ...bash, tool_input: { command: 'echo "<b>" && ls', description: 'Print & list' } }, permissionChoices(bash, true));
  assert.match(html, /^🔐 <b>Claude asks to use Bash<\/b>/);
  assert.match(html, /<i>Print &amp; list<\/i>/);
  assert.match(html, /<pre>command: echo "&lt;b&gt;" &amp;&amp; ls<\/pre>/);
  assert.match(html, /1\. Yes\n2\. Yes, and don't ask again for Bash\(npm test:\*\) in this project\n3\. No$/);
  const two = permissionHtml(artifact, permissionChoices(artifact, false));
  assert.doesNotMatch(two, /1\. Yes/);
  // Yes in green and No in red, side by side; longer lists one a row, the other ways of saying yes in blue.
  assert.deepEqual(permissionButtons('ab12', permissionChoices(artifact, false)), [
    [
      { text: '✅ Yes', callback_data: 'vsc:ab12:0:0', style: 'success' },
      { text: '❌ No', callback_data: 'vsc:ab12:0:1', style: 'danger' },
    ],
  ]);
  assert.deepEqual(
    permissionButtons('ab12', permissionChoices(bash, true)).map((r) => [r[0].text, r[0].style]),
    [
      ['✅ Yes', 'success'],
      ["✅ Yes, and don't ask again for Bash(npm test:*) in this pro…", 'primary'],
      ['❌ No', 'danger'],
    ],
  );
});

test('a question on Telegram: each option with its description and its preview, and buttons to pick one or several', () => {
  const html = questionHtml(color, 0, 2);
  assert.match(html, /^❓ <b>Color<\/b> · 1 of 2\n\nWhich color\?/);
  assert.match(html, /<b>1\. Red<\/b>\n<pre>\+-----\+\n\| &lt;R&gt; \|\n\+-----\+<\/pre>/);
  assert.match(html, /<b>2\. Blue<\/b> — Calm/);
  assert.match(html, /Pick one\. Or send your own answer as a message\.$/);
  // Options all alike, numbered; the one Claude recommends with ⭐, not in colour.
  const recommended = { ...color, options: [{ label: 'Deploy now (Recommended)' }, { label: 'Wait' }] };
  assert.deepEqual(
    questionButtons('q1', 0, recommended).map((r) => [r[0].text, r[0].style]),
    [
      ['1. Deploy now ⭐', undefined],
      ['2. Wait', undefined],
    ],
  );
  assert.match(questionHtml(recommended, 0, 1), /<b>1\. Deploy now ⭐<\/b>/);
  assert.deepEqual(questionButtons('q1', 0, color).map((r) => r[0].text), ['1. Red', '2. Blue', '3. Green']);
  // Several allowed: the ones picked green with ✓, and Done in blue with how many.
  const multi = questionButtons('q1', 1, sizes, new Set([1]));
  assert.deepEqual(
    multi.map((r) => [r[0].text, r[0].style]),
    [
      ['1. S', undefined],
      ['✓ 2. M', 'success'],
      ['3. L', undefined],
      ['Done (1)', 'primary'],
    ],
  );
  assert.equal(multi[3][0].callback_data, 'vsc:q1:1:d');
  assert.equal(questionButtons('q1', 1, sizes).at(-1)![0].text, 'Done');
  assert.match(questionHtml(sizes, 1, 2), /Pick one or more, then tap Done\./);
  // Long previews are shortened so that the message fits.
  const big = { ...color, options: color.options.map((o) => ({ ...o, preview: 'x'.repeat(5_000) })) };
  assert.ok(questionHtml(big, 0, 1).length < 4_096);
});

test('as a rich message, a question lists its options, then has a button for each together, on the left', () => {
  const rich = questionRich('q1', 0, 2, color);
  assert.equal(
    rich,
    [
      '<h4>❓ Color · 1 of 2</h4>',
      '<p>Which color?</p>',
      '<p><b>1. Red</b></p>',
      '<pre>+-----+\n| &lt;R&gt; |\n+-----+</pre>',
      '<p><b>2. Blue</b> — <i>Calm</i></p>',
      '<p><b>3. Green</b></p>',
      '<tg-button-row align="left"><tg-button type="callback_data" data="vsc:q1:0:0">1. Red</tg-button></tg-button-row>',
      '<tg-button-row align="left"><tg-button type="callback_data" data="vsc:q1:0:1">2. Blue</tg-button></tg-button-row>',
      '<tg-button-row align="left"><tg-button type="callback_data" data="vsc:q1:0:2">3. Green</tg-button></tg-button-row>',
      '<footer>Pick one. Or send your own answer as a message.</footer>',
    ].join('\n'),
  );
  // Several: no list when no option says more than its name; the ones picked green with ✓; Done after them.
  const multi = questionRich('q1', 1, 2, sizes, new Set([1]));
  assert.equal(
    multi,
    [
      '<h4>❓ Sizes · 2 of 2</h4>',
      '<p>Which sizes?</p>',
      '<tg-button-row align="left"><tg-button type="callback_data" data="vsc:q1:1:0">1. S</tg-button></tg-button-row>',
      '<tg-button-row align="left"><tg-button type="callback_data" style="success" data="vsc:q1:1:1">✓ 2. M</tg-button></tg-button-row>',
      '<tg-button-row align="left"><tg-button type="callback_data" data="vsc:q1:1:2">3. L</tg-button></tg-button-row>',
      '<tg-button-row align="left"><tg-button type="callback_data" style="primary" data="vsc:q1:1:d">Done (1)</tg-button></tg-button-row>',
      '<footer>Pick one or more, then tap Done. Or send your own answer as a message.</footer>',
    ].join('\n'),
  );
  // Answered: the options as a list, the ones picked ticked, and no buttons.
  const done = questionRich('q1', 1, 2, sizes, new Set([0, 2]), '');
  assert.match(done, /<ul><li><input type="checkbox" checked>S<\/li><li><input type="checkbox">M<\/li><li><input type="checkbox" checked>L<\/li><\/ul>$/);
  assert.doesNotMatch(done, /tg-button/);
  assert.match(questionRich('q1', 0, 1, color, new Set(), '✅ <b>Teal</b>'), /^<h4>❓ Color<\/h4>[^]*<\/ul>\n<p>✅ <b>Teal<\/b><\/p>$/);
  // A permission prompt with more than Yes and No: its choices whole, one a line.
  const perm = permissionRich('ab12', bash, permissionChoices(bash, true));
  assert.match(perm, /^<h4>🔐 Claude asks to use Bash<\/h4>\n<p><i>Run the tests<\/i><\/p>\n<pre>command: npm test<\/pre>\n/);
  assert.match(perm, /style="primary" data="vsc:ab12:0:1">✅ Yes, and don't ask again for Bash\(npm test:\*\) in this project<\/tg-button><\/tg-button-row>\n<tg-button-row align="left"><tg-button type="callback_data" style="danger" data="vsc:ab12:0:2">❌ No<\/tg-button><\/tg-button-row>$/);
  assert.match(permissionRich('ab12', bash, permissionChoices(bash, true), '❌ No'), /<\/pre>\n<p>❌ No<\/p>$/);
});

test('the answers go back in the tool input, with the preview of the option picked', () => {
  assert.equal(readQuestions({ questions: [{ question: 'q', options: [{ description: 'no label' }] }] }), undefined);
  assert.equal(readQuestions({}), undefined);
  assert.deepEqual(
    withAnswers({ questions: [color, sizes] }, [
      { question: 'Which color?', answer: 'Red', preview: 'box' },
      { question: 'Which sizes?', answer: 'S, L' },
    ]),
    { questions: [color, sizes], answers: { 'Which color?': 'Red', 'Which sizes?': 'S, L' }, annotations: { 'Which color?': { preview: 'box' } } },
  );
  assert.deepEqual(JSON.parse(hookOutput({ behavior: 'allow' })), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
  const hook = (hookSettings(4567, 'k') as { hooks: { PermissionRequest: Array<{ hooks: Array<Record<string, unknown>> }> } }).hooks.PermissionRequest[0].hooks[0];
  assert.equal(hook.type, 'http');
  assert.equal(hook.url, 'http://127.0.0.1:4567/hook');
  assert.deepEqual(hook.headers, { Authorization: 'Bearer k' });
  assert.equal(esc('a<b>&c'), 'a&lt;b&gt;&amp;c');
});

// ------------------------------------------------------------------ the plugin

test('the plugin hands VS Code relayed prompts, its button presses and answers, only with the variable set', () => {
  const server = [
    'mcp.setNotificationHandler(',
    '  async ({ params }) => {',
    '    const { request_id, tool_name, description, input_preview } = params',
    '    pendingPermissions.set(request_id, { tool_name, description, input_preview })',
    '  },',
    ')',
    "bot.on('callback_query:data', async ctx => {",
    '  const data = ctx.callbackQuery.data',
    '  const m = /^perm:/.exec(data)',
    '})',
    'async function handleInbound(ctx, text, downloadImage, attachment) {',
    '  const chat_id = String(ctx.chat!.id)',
    '  const permMatch = PERMISSION_REPLY_RE.exec(text)',
    '}',
  ].join('\n');
  const out = pluginWithVsCodePrompts(server)!;
  assert.match(out, /= params\n {4}if \(process\.env\.CLAUDE_ACCOUNTS_PROMPTS && await vscodeTakes\('relay', params\)\) return\n {4}pendingPermissions/);
  assert.match(out, /const data = ctx\.callbackQuery\.data\n {2}if \(process\.env\.CLAUDE_ACCOUNTS_PROMPTS && data\.startsWith\('vsc:'\)\) \{/);
  assert.match(out, /if \(process\.env\.CLAUDE_ACCOUNTS_PROMPTS && !downloadImage && !attachment && await vscodeTakes\('text', \{ from: String\(from\.id\), chat: chat_id, text \}\)\) return\n {2}const permMatch/);
  assert.match(out, /\nfunction vscodeCall\(what: string, body: unknown\)/);
  assert.match(out, new RegExp(`process\\.env\\.${PROMPTS_KEY_VAR}`));
  assert.equal(PROMPTS_VAR, 'CLAUDE_ACCOUNTS_PROMPTS');
  // Once only; and not at all when a piece is not where it is expected.
  assert.equal(pluginWithVsCodePrompts(out), undefined);
  assert.equal(pluginWithVsCodePrompts(server.replace('  const data = ctx.callbackQuery.data\n', '')), undefined);
});

// ------------------------------------------------------------------ the server

interface Sent {
  chat: string;
  id: number;
  html: string;
  buttons: InlineButton[][];
  rich: boolean;
}

/** The buttons of a rich message, a line of them a row. */
const rowsOf = (html: string): InlineButton[][] =>
  [...html.matchAll(/<tg-button-row align="left">(.*?)<\/tg-button-row>/g)].map((row) =>
    [...row[1].matchAll(/<tg-button type="callback_data"(?: style="(\w+)")? data="([^"]+)">(.*?)<\/tg-button>/g)].map((b) => ({
      text: b[3].replace(/&#39;|&apos;/g, "'"),
      callback_data: b[2],
      ...(b[1] ? { style: b[1] as InlineButton['style'] } : {}),
    })),
  );

/** A relay on a free port with Telegram faked: sent and edited messages are kept. rich: false, Telegram takes no rich message. */
async function relay(opts: { chats?: string[]; press?: (keys: string) => boolean; rich?: boolean } = {}) {
  const sent: Sent[] = [];
  const edits: Sent[] = [];
  const warnings: string[] = [];
  let next = 100;
  const r = new PromptRelay({
    target: () => ({ token: 't', chats: opts.chats ?? ['1082'] }),
    press: opts.press ?? (() => true),
    log: { info: () => undefined, warn: (m) => void warnings.push(m) },
    send: async (_t, chat, html, buttons = []) => {
      const m = { chat: String(chat), id: next++, html, buttons, rich: false };
      sent.push(m);
      return { message_id: m.id };
    },
    edit: async (_t, chat, id, html, buttons = []) => {
      edits.push({ chat: String(chat), id, html, buttons, rich: false });
    },
    sendRich: async (_t, chat, html) => {
      if (opts.rich === false) throw new Error('Bad Request: method not found');
      const m = { chat: String(chat), id: next++, html, buttons: rowsOf(html), rich: true };
      sent.push(m);
      return { message_id: m.id };
    },
    editRich: async (_t, chat, id, html) => {
      edits.push({ chat: String(chat), id, html, buttons: rowsOf(html), rich: true });
    },
    relayWaitMs: 300,
    keysWaitMs: 300,
  });
  const { port, key } = await r.listen();
  const post = (what: string, body: unknown, signal?: AbortSignal) =>
    fetch(`http://127.0.0.1:${port}/${what}`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body), signal });
  const press = async (data: string, from = '1082') => (await post('button', { data, from })).text();
  const untilSent = async (n: number) => {
    for (let i = 0; i < 100 && sent.length < n; i++) await new Promise((res) => setTimeout(res, 20));
    assert.ok(sent.length >= n, `expected ${n} messages, got ${sent.length}`);
  };
  return { r, sent, edits, warnings, post, press, untilSent };
}

/** The decision a hook's answer carries (spaces written while it waited come first). */
const decision = async (res: Response) => (JSON.parse(await res.text()) as { hookSpecificOutput: { decision: Record<string, unknown> } }).hookSpecificOutput.decision;

test('a question with one choice and one with several are answered from Telegram, and the hook gets the answers', async () => {
  const t = await relay();
  try {
    const hook = t.post('hook', ask([color, sizes]));
    await t.untilSent(2);
    const [q1, q2] = t.sent;
    assert.ok(q1.rich && q2.rich);
    assert.match(q1.html, /Which color\?/);
    assert.equal(await t.press(q1.buttons[1][0].callback_data), '✅ Blue');
    assert.match(t.edits.at(-1)!.html, /<li><input type="checkbox">Red<\/li><li><input type="checkbox" checked>Blue<\/li>/);
    assert.deepEqual(t.edits.at(-1)!.buttons, []);
    assert.equal(await t.press(q2.buttons[3][0].callback_data), 'Pick at least one first, or send your own answer.');
    assert.equal(await t.press(q2.buttons[2][0].callback_data), '✓ L');
    assert.equal(await t.press(q2.buttons[0][0].callback_data), '✓ S');
    assert.deepEqual(t.edits.at(-1)!.buttons.map((r) => r[0].text), ['✓ 1. S', '2. M', '✓ 3. L', 'Done (2)']);
    assert.equal(await t.press(q2.buttons[3][0].callback_data), '✅ S, L');
    const d = await decision(await hook);
    assert.equal(d.behavior, 'allow');
    assert.deepEqual((d.updatedInput as { answers: unknown }).answers, { 'Which color?': 'Blue', 'Which sizes?': 'S, L' });
    assert.equal(await t.press(q1.buttons[0][0].callback_data), 'This was answered already.');
  } finally {
    t.r.dispose();
  }
});

test('a message typed on Telegram answers the question waiting there, with the preview of a picked option kept', async () => {
  const t = await relay();
  try {
    const hook = t.post('hook', ask([color, sizes]));
    await t.untilSent(2);
    // Commands the extension answers are not answers.
    assert.equal((await t.post('text', { from: '1082', chat: '1082', text: '/quota' })).status, 204);
    assert.equal((await t.post('text', { from: '999', chat: '999', text: 'purple' })).status, 204);
    assert.equal(await t.press(t.sent[0].buttons[0][0].callback_data), '✅ Red');
    assert.equal((await t.post('text', { from: '1082', chat: '1082', text: 'XL only' })).status, 200);
    const d = await decision(await hook);
    assert.deepEqual((d.updatedInput as { answers: unknown }).answers, { 'Which color?': 'Red', 'Which sizes?': 'XL only' });
    assert.deepEqual((d.updatedInput as { annotations: unknown }).annotations, { 'Which color?': { preview: color.options[0].preview } });
    // No question waits any more: messages go to Claude.
    assert.equal((await t.post('text', { from: '1082', chat: '1082', text: 'thanks' })).status, 204);
  } finally {
    t.r.dispose();
  }
});

test('a relayed prompt is answered by the hook with the option picked, and the plugin sends nothing of its own', async () => {
  const t = await relay();
  try {
    const hook = t.post('hook', bash);
    assert.equal((await t.post('relay', { request_id: 'abcde', tool_name: 'Bash' })).status, 200);
    await t.untilSent(1);
    assert.ok(t.sent[0].rich);
    assert.deepEqual(
      t.sent[0].buttons.map((r) => r[0].text),
      ['✅ Yes', "✅ Yes, and don't ask again for Bash(npm test:*) in this project", '❌ No'],
    );
    // Only the people allowed may answer.
    assert.equal(await t.press(t.sent[0].buttons[1][0].callback_data, '999'), 'You may not answer this.');
    assert.equal(await t.press(t.sent[0].buttons[1][0].callback_data), "✅ Yes, and don't ask again for Bash(npm test:*) in this project");
    assert.deepEqual(await decision(await hook), { behavior: 'allow', updatedPermissions: [bash.permission_suggestions[0]] });
    // A relayed prompt nobody shows here is left to the plugin.
    assert.equal((await t.post('relay', { request_id: 'fghij', tool_name: 'Write' })).status, 404);
  } finally {
    t.r.dispose();
  }
});

test('No denies through the hook, with words that tell Claude to ask on Telegram', async () => {
  const t = await relay();
  try {
    const hook = t.post('hook', artifact);
    await t.untilSent(1);
    // Yes and No: under the message, side by side.
    assert.equal(t.sent[0].rich, false);
    assert.equal(await t.press(t.sent[0].buttons[0][1].callback_data), '❌ No');
    assert.deepEqual(await decision(await hook), { behavior: 'deny', message: DENIED });
    assert.match(t.edits.at(-1)!.html, /❌ No$/);
  } finally {
    t.r.dispose();
  }
});

test('Yes to a prompt a hook may not allow is typed into the terminal, and counts once the prompt closes', async () => {
  const abort = new AbortController();
  const pressed: string[] = [];
  const t = await relay({
    press: (keys) => {
      pressed.push(keys);
      setTimeout(() => abort.abort(), 50); // Claude Code ends the hook's request when the prompt closes
      return true;
    },
  });
  try {
    const hook = t.post('hook', artifact, abort.signal).catch(() => undefined);
    await t.untilSent(1);
    assert.equal(await t.press(t.sent[0].buttons[0][0].callback_data), '✅ Yes');
    assert.deepEqual(pressed, ['1']);
    await hook;
    assert.match(t.edits.at(-1)!.html, /✅ Yes$/);
  } finally {
    t.r.dispose();
  }
});

test('typing is refused while another prompt is open, and reported when the prompt stays open', async () => {
  const pressed: string[] = [];
  const t = await relay({ press: (k) => (pressed.push(k), true) });
  try {
    void t.post('hook', artifact).catch(() => undefined);
    void t.post('hook', { ...artifact, tool_input: { slug: 'other' } }).catch(() => undefined);
    await t.untilSent(2);
    assert.equal(await t.press(t.sent[0].buttons[0][0].callback_data), 'Another prompt is open in VS Code: answer there.');
    assert.deepEqual(pressed, []);
    assert.equal(await t.press(t.sent[1].buttons[0][1].callback_data), '❌ No');
    assert.equal(await t.press(t.sent[0].buttons[0][0].callback_data), 'VS Code could not answer it: answer in VS Code.');
    assert.deepEqual(pressed, ['1']);
  } finally {
    t.r.dispose();
  }
});

test('a prompt answered in the terminal shows so on Telegram, and its buttons go', async () => {
  const abort = new AbortController();
  const t = await relay();
  try {
    const hook = t.post('hook', ask([color]), abort.signal).catch(() => undefined);
    await t.untilSent(1);
    abort.abort();
    await hook;
    for (let i = 0; i < 50 && !t.edits.length; i++) await new Promise((res) => setTimeout(res, 20));
    assert.match(t.edits[0].html, /<li><input type="checkbox">Red<\/li>[^]*<p>⏹ Answered in VS Code\.<\/p>$/);
    assert.deepEqual(t.edits[0].buttons, []);
    assert.equal(await t.press(t.sent[0].buttons[0][0].callback_data), 'This was answered already.');
  } finally {
    t.r.dispose();
  }
});

test('when Telegram takes no rich message, a question goes as a plain one, with its buttons under it', async () => {
  const t = await relay({ rich: false });
  try {
    const hook = t.post('hook', ask([sizes]));
    await t.untilSent(1);
    assert.equal(t.sent[0].rich, false);
    assert.match(t.sent[0].html, /^❓ <b>Sizes<\/b>/);
    assert.match(t.warnings[0], /did not take a rich message \(Bad Request: method not found\)/);
    assert.equal(await t.press(t.sent[0].buttons[1][0].callback_data), '✓ M');
    assert.deepEqual(t.edits.at(-1)!.buttons.map((r) => r[0].text), ['1. S', '✓ 2. M', '3. L', 'Done (1)']);
    assert.equal(await t.press(t.sent[0].buttons[3][0].callback_data), '✅ M');
    assert.match(t.edits.at(-1)!.html, /\n\n✅ <b>M<\/b>$/);
    assert.equal(t.edits.at(-1)!.rich, false);
    assert.deepEqual((await decision(await hook)).updatedInput, withAnswers(ask([sizes]).tool_input, [{ question: 'Which sizes?', answer: 'M' }]));
  } finally {
    t.r.dispose();
  }
});

test('the server answers only with its key, and lets the terminal ask alone when nobody is there to answer', async () => {
  const t = await relay({ chats: [] });
  try {
    const { port } = await t.r.listen();
    const bad = await fetch(`http://127.0.0.1:${port}/hook`, { method: 'POST', headers: { authorization: 'Bearer nope' }, body: '{}' });
    assert.equal(bad.status, 403);
    const res = await t.post('hook', bash);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '');
    assert.equal(t.sent.length, 0);
  } finally {
    t.r.dispose();
  }
});
