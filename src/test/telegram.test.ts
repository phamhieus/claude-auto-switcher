import { strict as assert } from 'assert';
import * as fs from 'fs';
import { after, test } from 'node:test';
import * as os from 'os';
import * as path from 'path';
import { findClaude, findOnPath } from '../claudePath';
import {
  accountsKeyboard,
  accountsNamed,
  allowedIds,
  allowedSenders,
  allowSender,
  anyoneAllowed,
  BOT_MENU,
  botId,
  botStateDir,
  disallowSender,
  findBunDir,
  findSavedBotToken,
  forgetFailedStart,
  forgetSavedBotToken,
  INSTALL_CANCELLED,
  installerCommand,
  isPlausibleBotToken,
  livePoller,
  mainKeyboard,
  maskToken,
  parseBotCommand,
  parseBots,
  patchPlugin,
  patchPluginPrompts,
  pluginWithoutOwnCommands,
  pathWith,
  personName,
  pluginInstalled,
  readAccess,
  runInstaller,
  SavedBots,
  PROMPTS_SESSION_NOTE,
  SESSION_NOTE,
  sessionArgs,
  TELEGRAM_CHANNEL,
  TELEGRAM_PLUGIN,
  telegramStateDir,
  telegramWarn,
  transcriptExists,
  transcriptFile,
  typingChat,
  withBot,
  withoutBot,
  writeAccess,
} from '../telegramSetup';

// ------------------------------------------------------------------ /switch, /next, /previous, /quota, /accounts

/** A message from the plugin as Claude Code writes it: handed to Claude (user), or queued while it is busy. */
const channel = (text: string, attrs = 'chat_id="1082" message_id="44" user="an" user_id="1082" ts="2026-12-12T09:00:00.000Z"') =>
  `<channel source="plugin:telegram:telegram" ${attrs}>\n${text}\n</channel>`;
const handed = (text: string, extra: object = {}) =>
  JSON.stringify({ type: 'user', isMeta: true, timestamp: '2026-12-12T09:00:01.000Z', message: { role: 'user', content: channel(text) }, ...extra });
const queued = (text: string) => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-12-12T09:00:01.000Z', content: channel(text) });

test('commands the extension answers are read from the session transcript, with what follows them', () => {
  const at = Date.parse('2026-12-12T09:00:00.000Z');
  assert.deepEqual(parseBotCommand(handed('/switch')), { command: 'switch', arg: '', chatId: '1082', messageId: '44', userId: '1082', at });
  assert.equal(parseBotCommand(handed('/switch 2'))?.arg, '2');
  assert.equal(parseBotCommand(handed('/SWITCH  work@example.com '))?.arg, 'work@example.com');
  assert.equal(parseBotCommand(handed('/switch@my_claude_bot personal'))?.arg, 'personal');
  assert.equal(parseBotCommand(handed('/accounts'))?.command, 'accounts');
  assert.equal(parseBotCommand(handed('/next'))?.command, 'next');
  assert.equal(parseBotCommand(handed('/previous'))?.command, 'previous');
  assert.equal(parseBotCommand(handed('/quota'))?.command, 'quota');
  // Short and familiar names.
  assert.equal(parseBotCommand(handed('/prev'))?.command, 'previous');
  assert.equal(parseBotCommand(handed('/Usage'))?.command, 'quota');
  // Queued while Claude was busy: the same message, which the caller answers once.
  assert.deepEqual(parseBotCommand(queued('/switch')), parseBotCommand(handed('/switch')));
  // Content as one text block.
  const block = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: channel('/switch') }] } });
  assert.equal(parseBotCommand(block)?.command, 'switch');
});

test('the bot’s buttons send words that are read as the commands they stand for', () => {
  assert.equal(parseBotCommand(handed('📊 Quota'))?.command, 'quota');
  assert.equal(parseBotCommand(handed('📋 Accounts'))?.command, 'accounts');
  assert.equal(parseBotCommand(handed('⬅️ Previous'))?.command, 'previous');
  assert.equal(parseBotCommand(handed('Next ➡️'))?.command, 'next');
  assert.equal(parseBotCommand(handed('« Back'))?.command, 'menu');
  assert.equal(parseBotCommand(handed('/menu'))?.command, 'menu');
  // An account's button: its whole name, whatever its mark.
  assert.deepEqual(
    { ...parseBotCommand(handed('🔄 personal@example.com')) },
    { ...parseBotCommand(handed('🔄 personal@example.com')), command: 'switch', arg: 'personal@example.com', button: true },
  );
  assert.equal(parseBotCommand(handed('⏳ Team 2'))?.arg, 'Team 2');
  assert.equal(parseBotCommand(handed('✅')), undefined);
  assert.equal(parseBotCommand(handed('Quota')), undefined);
});

test('the buttons: usage and accounts, previous and next; then one per account, marked, and Back', () => {
  const rows = (k: { keyboard: Array<Array<{ text: string }>> }) => k.keyboard.map((r) => r.map((b) => b.text));
  assert.deepEqual(rows(mainKeyboard()), [
    ['📊 Quota', '📋 Accounts'],
    ['⬅️ Previous', 'Next ➡️'],
  ]);
  assert.equal(mainKeyboard().is_persistent, true);
  // The menu has the extension's commands only: the plugin's explain pairing codes, which are not used.
  assert.deepEqual(BOT_MENU.map((c) => c.command), ['menu', 'quota', 'next', 'previous', 'switch', 'accounts']);
  const k = accountsKeyboard([
    { label: 'work@example.com', mark: 'inUse' },
    { label: ' personal@example.com ', mark: 'ready' },
    { label: 'team', mark: 'limited' },
    { label: 'old', mark: 'off' },
  ]);
  assert.deepEqual(rows(k), [['✅ work@example.com'], ['🔄 personal@example.com'], ['⏳ team'], ['⛔ old'], ['« Back']]);
  // Each account's button is read back as a switch to it.
  for (const [text] of rows(k).slice(0, 4)) assert.equal(parseBotCommand(handed(text))?.command, 'switch');
});

test('the plugin’s own /start, /help and /status are turned off where the extension runs it, and only there', () => {
  const server = [
    "bot.command('start', async ctx => {",
    '  await ctx.reply(`To pair: …`)',
    '})',
    '',
    "bot.command('help', async ctx => {})",
    "bot.command('status', async ctx => {})",
    "bot.on('message:text', async ctx => {})",
  ].join('\n');
  const patched = pluginWithoutOwnCommands(server)!;
  assert.match(patched, /^if \(!process\.env\.CLAUDE_ACCOUNTS_TELEGRAM\) bot\.command\('start', /);
  assert.match(patched, /\nif \(!process\.env\.CLAUDE_ACCOUNTS_TELEGRAM\) bot\.command\('help', /);
  assert.match(patched, /\nif \(!process\.env\.CLAUDE_ACCOUNTS_TELEGRAM\) bot\.command\('status', /);
  assert.match(patched, /\nbot\.on\('message:text'/);
  // Once only; and not at all when the code is not as expected.
  assert.equal(pluginWithoutOwnCommands(patched), undefined);
  assert.equal(pluginWithoutOwnCommands(server.replace("bot.command('help', ", "bot.command('aide', ")), undefined);
  assert.equal(pluginWithoutOwnCommands(`${server}\nbot.command('start', async ctx => {})`), undefined);
});

test('patchPlugin patches each install of the plugin, once', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-acct-patch-'));
  try {
    assert.equal(patchPlugin(home), 'unknown');
    const dir = path.join(home, 'plugins', 'cache', 'telegram', '0.0.7');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'server.ts'), "bot.command('start', a)\nbot.command('help', b)\nbot.command('status', c)\n");
    fs.writeFileSync(path.join(home, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { [TELEGRAM_PLUGIN]: [{ installPath: dir }] } }));
    assert.equal(patchPlugin(home), 'done');
    assert.match(fs.readFileSync(path.join(dir, 'server.ts'), 'utf8'), /^if \(!process\.env\.CLAUDE_ACCOUNTS_TELEGRAM\) bot\.command\('start', a\)/);
    assert.equal(patchPlugin(home), 'already');
    // The prompts patch needs code this one has not: it is left alone, and the commands patch stays.
    assert.equal(patchPluginPrompts(home), 'unknown');
    assert.equal(patchPlugin(home), 'already');
    // Code not as expected: left alone.
    fs.writeFileSync(path.join(dir, 'server.ts'), "bot.command('start', a)\n");
    assert.equal(patchPlugin(home), 'unknown');
    assert.equal(fs.readFileSync(path.join(dir, 'server.ts'), 'utf8'), "bot.command('start', a)\n");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('anything else in a transcript is not a command', () => {
  assert.equal(parseBotCommand(handed('hi')), undefined);
  assert.equal(parseBotCommand(handed('/switching to tabs')), undefined);
  assert.equal(parseBotCommand(handed('please /switch')), undefined);
  // The plugin's own commands, which the patched plugin passes on, get the extension's help.
  assert.equal(parseBotCommand(handed('/start'))?.command, 'help');
  assert.equal(parseBotCommand(handed('/help'))?.command, 'help');
  assert.equal(parseBotCommand(handed('/status'))?.command, 'help');
  assert.equal(parseBotCommand(handed('/started')), undefined);
  assert.equal(parseBotCommand(handed('/nextjs app')), undefined);
  assert.equal(parseBotCommand(handed('/switch', { isSidechain: true })), undefined);
  // The message quoted in a tool result, or written by Claude.
  const toolResult = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: channel('/switch') }] } });
  assert.equal(parseBotCommand(toolResult), undefined);
  const said = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: channel('/switch') }] } });
  assert.equal(parseBotCommand(said), undefined);
  // Not from the plugin, or without who sent it.
  assert.equal(parseBotCommand(handed('/switch').replace('plugin:telegram:telegram', 'plugin:discord:discord')), undefined);
  const noUser = JSON.stringify({ type: 'user', message: { content: channel('/switch', 'chat_id="1" message_id="2"') } });
  assert.equal(parseBotCommand(noUser), undefined);
  assert.equal(parseBotCommand('not json plugin:telegram:telegram'), undefined);
  assert.equal(parseBotCommand(''), undefined);
});

test('/switch finds an account by its number, its name, the start of its name, or a part only one name has', () => {
  const list = [{ label: 'work@example.com' }, { label: 'personal@example.com' }, { label: 'Team' }];
  assert.deepEqual(accountsNamed(list, '2'), [list[1]]);
  assert.deepEqual(accountsNamed(list, '4'), []);
  assert.deepEqual(accountsNamed(list, '0'), []);
  assert.deepEqual(accountsNamed(list, 'team'), [list[2]]);
  assert.deepEqual(accountsNamed(list, 'PERS'), [list[1]]);
  assert.deepEqual(accountsNamed(list, 'ork@'), [list[0]]);
  assert.deepEqual(accountsNamed(list, 'example'), [list[0], list[1]]);
  assert.deepEqual(accountsNamed(list, 'nobody'), []);
  assert.deepEqual(accountsNamed(list, '  '), []);
  // A whole name wins over names that only start with it.
  assert.deepEqual(accountsNamed([{ label: 'Team' }, { label: 'Team 2' }], 'team'), [{ label: 'Team' }]);
});

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-acct-telegram-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

let n = 0;
function dir(): string {
  const d = path.join(root, String(n++));
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/** Made up: shaped like a bot token, not one. */
const TOKEN = `123456789:${'A'.repeat(35)}`;

test('a bot token is the bot number, a colon and the secret', () => {
  assert.ok(isPlausibleBotToken(TOKEN));
  assert.ok(!isPlausibleBotToken('sk-ant-oat01-abc'));
  assert.ok(!isPlausibleBotToken('12345:short'));
  assert.ok(!isPlausibleBotToken(` ${TOKEN}`));
});

test('the state folder follows TELEGRAM_STATE_DIR, then CLAUDE_CONFIG_DIR', () => {
  assert.equal(telegramStateDir({ TELEGRAM_STATE_DIR: '/s' }), '/s');
  assert.equal(telegramStateDir({ CLAUDE_CONFIG_DIR: path.join('/c') }), path.join('/c', 'channels', 'telegram'));
  assert.equal(telegramStateDir({}), path.join(os.homedir(), '.claude', 'channels', 'telegram'));
});

test('allowing someone turns strangers away and keeps the rest of access.json', () => {
  const d = dir();
  assert.deepEqual(readAccess(d), {}); // no file
  writeAccess(d, { dmPolicy: 'pairing', allowFrom: ['1', '2'], groups: { '-100': { requireMention: true } }, ackReaction: '👀', pending: { abc: {} } });
  const a = allowSender(readAccess(d), '2');
  assert.equal(a.dmPolicy, 'allowlist');
  assert.deepEqual(a.allowFrom, ['1', '2']);
  assert.deepEqual(a.groups, { '-100': { requireMention: true } });
  assert.equal(a.ackReaction, '👀');
  assert.deepEqual(a.pending, { abc: {} });
  writeAccess(d, a);
  assert.deepEqual(readAccess(d), a);
  assert.deepEqual(fs.readdirSync(d), ['access.json']); // no temporary file left
});

test('a new access.json has every key the plugin expects', () => {
  assert.deepEqual(allowSender({}, '7'), { dmPolicy: 'allowlist', allowFrom: ['7'], groups: {}, pending: {} });
});

test('only an allowlist counts as people allowed', () => {
  assert.deepEqual(allowedSenders({ dmPolicy: 'allowlist', allowFrom: ['1', 2 as unknown as string] }), ['1']);
  assert.deepEqual(allowedSenders({ dmPolicy: 'pairing', allowFrom: ['1'] }), []);
  assert.deepEqual(allowedSenders({}), []);
});

test('an unreadable access.json reads as empty', () => {
  const d = dir();
  fs.writeFileSync(path.join(d, 'access.json'), '[1,2]');
  assert.deepEqual(readAccess(d), {});
  fs.writeFileSync(path.join(d, 'access.json'), '{oops');
  assert.deepEqual(readAccess(d), {});
});

test('a token in the plugin .env is found, and taken out with the rest of the file kept', () => {
  const d = dir();
  const env = path.join(d, '.env');
  fs.writeFileSync(env, `# bot\nTELEGRAM_BOT_TOKEN="${TOKEN}"\nOTHER=1\n`);
  assert.deepEqual(findSavedBotToken(d), { token: TOKEN, file: env });
  assert.deepEqual(forgetSavedBotToken(d), [env]);
  assert.equal(fs.readFileSync(env, 'utf8'), '# bot\nOTHER=1\n');
  assert.equal(findSavedBotToken(d), undefined);
  assert.deepEqual(forgetSavedBotToken(d), []);
});

test('an .env holding only the token goes, and a bot-token file is found and removed too', () => {
  const d = dir();
  fs.writeFileSync(path.join(d, '.env'), `TELEGRAM_BOT_TOKEN=${TOKEN}\r\n`);
  fs.writeFileSync(path.join(d, 'bot-token'), `${TOKEN}\n`);
  assert.equal(findSavedBotToken(d)?.file, path.join(d, '.env'));
  assert.equal(forgetSavedBotToken(d).length, 2);
  assert.deepEqual(fs.readdirSync(d), []);
});

test('a bot-token file alone is found', () => {
  const d = dir();
  fs.writeFileSync(path.join(d, 'bot-token'), TOKEN);
  assert.deepEqual(findSavedBotToken(d), { token: TOKEN, file: path.join(d, 'bot-token') });
});

test('the plugin counts as installed when Claude Code lists an install of it', () => {
  const home = dir();
  assert.ok(!pluginInstalled(home));
  fs.mkdirSync(path.join(home, 'plugins'));
  const list = path.join(home, 'plugins', 'installed_plugins.json');
  fs.writeFileSync(list, JSON.stringify({ version: 2, plugins: { 'other@x': [{}] } }));
  assert.ok(!pluginInstalled(home));
  fs.writeFileSync(list, JSON.stringify({ version: 2, plugins: { [TELEGRAM_PLUGIN]: [{ scope: 'user' }] } }));
  assert.ok(pluginInstalled(home));
});

test('a poller is live only while its process is', () => {
  const d = dir();
  assert.equal(livePoller(d), undefined);
  fs.writeFileSync(path.join(d, 'bot.pid'), String(process.pid));
  assert.equal(livePoller(d), undefined); // this process is never the poller
  fs.writeFileSync(path.join(d, 'bot.pid'), String(process.ppid));
  assert.equal(livePoller(d), process.ppid);
  fs.writeFileSync(path.join(d, 'bot.pid'), '99999999');
  assert.equal(livePoller(d), undefined);
  fs.writeFileSync(path.join(d, 'bot.pid'), 'x');
  assert.equal(livePoller(d), undefined);
});

test('the plugin server comes off the needs-auth list, and the other servers stay', () => {
  const d = dir();
  const file = path.join(d, 'mcp-needs-auth-cache.json');
  assert.equal(forgetFailedStart(d), false); // no list
  fs.writeFileSync(file, JSON.stringify({ figma: { timestamp: 1 }, 'plugin:telegram:telegram': { timestamp: 2, id: 'x' } }));
  assert.equal(forgetFailedStart(d), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { figma: { timestamp: 1 } });
  assert.equal(forgetFailedStart(d), false); // not listed any more: the file is left as it is
  fs.writeFileSync(file, 'not json');
  assert.equal(forgetFailedStart(d), false);
  assert.equal(fs.readFileSync(file, 'utf8'), 'not json');
});

test('bun is found on the PATH, else where its installers put it', () => {
  const exe = process.platform === 'win32' ? 'bun.exe' : 'bun';
  const home = dir();
  const onPath = dir();
  fs.writeFileSync(path.join(onPath, exe), '');
  const local = path.join(home, 'local');
  const env = process.platform === 'win32' ? { Path: onPath, PATHEXT: '.EXE', LOCALAPPDATA: local } : { PATH: onPath };
  assert.equal(findBunDir(env, process.platform, home), onPath);
  const bare = process.platform === 'win32' ? { Path: '', PATHEXT: '.EXE', LOCALAPPDATA: local } : { PATH: '' };
  assert.equal(findBunDir(bare, process.platform, home), undefined);
  const own = path.join(home, '.bun', 'bin');
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(path.join(own, exe), '');
  assert.equal(findBunDir(bare, process.platform, home), own);
});

test('winget puts bun in its package folder', () => {
  const home = dir();
  const local = path.join(home, 'local');
  const pkg = path.join(local, 'Microsoft', 'WinGet', 'Packages', 'Oven-sh.Bun_Microsoft.Winget.Source_8wekyb3d8bbwe', 'bun-windows-x64');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'bun.exe'), '');
  assert.equal(findBunDir({ Path: '', PATHEXT: '.EXE', LOCALAPPDATA: local }, 'win32', home), pkg);
});

test('bun goes first on the PATH, once', () => {
  const a = path.resolve('/a');
  const b = path.resolve('/b');
  assert.deepEqual(pathWith({ Path: [a, b].join(path.delimiter) }, b), { key: 'Path', value: [b, a].join(path.delimiter) });
  assert.deepEqual(pathWith({}, b), { key: 'PATH', value: b });
});

test('findOnPath gives the full path, in PATHEXT order on Windows', () => {
  const d = dir();
  fs.writeFileSync(path.join(d, 'claude.cmd'), '');
  fs.writeFileSync(path.join(d, 'claude.exe'), '');
  assert.equal(findOnPath('claude', { Path: d, PATHEXT: '.EXE;.CMD' }, 'win32'), path.join(d, 'claude.exe'));
  assert.equal(findOnPath('claude', { Path: d, PATHEXT: '.CMD;.EXE' }, 'win32'), path.join(d, 'claude.cmd'));
  assert.equal(findOnPath('nothing', { Path: d, PATHEXT: '.EXE' }, 'win32'), undefined);
});

test('findClaude falls back to the copy of the Claude Code extension', () => {
  const bundled = dir();
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  fs.writeFileSync(path.join(bundled, exe), '');
  const env = process.platform === 'win32' ? { Path: '', PATHEXT: '.EXE' } : { PATH: '' };
  assert.equal(findClaude(env, process.platform, bundled), path.join(bundled, exe));
  assert.equal(findClaude(env, process.platform, undefined), undefined);
});

test('the session starts with the channel and its own id, and resumes that id later', () => {
  const rest = ['--disallowedTools', 'AskUserQuestion', '--append-system-prompt', SESSION_NOTE];
  assert.deepEqual(sessionArgs('id-1', false), ['--channels', TELEGRAM_CHANNEL, '--session-id', 'id-1', ...rest]);
  assert.deepEqual(sessionArgs('id-1', true), ['--channels', TELEGRAM_CHANNEL, '--resume', 'id-1', ...rest]);
  // With VS Code showing prompts and questions on Telegram: its hook, and AskUserQuestion allowed.
  assert.deepEqual(sessionArgs('id-1', true, 'C:\\store\\telegram-prompts.json'), [
    '--channels',
    TELEGRAM_CHANNEL,
    '--resume',
    'id-1',
    '--settings',
    'C:\\store\\telegram-prompts.json',
    '--append-system-prompt',
    PROMPTS_SESSION_NOTE,
  ]);
});

test('the session notes: replies shown here too, choices asked as a numbered list; they pass through cmd.exe unchanged', () => {
  assert.match(SESSION_NOTE, /also write the same answer as plain text in this chat/);
  assert.match(SESSION_NOTE, /number the options 1, 2, 3/);
  assert.doesNotMatch(SESSION_NOTE, /["<>&|^%!]/);
  assert.match(PROMPTS_SESSION_NOTE, /use AskUserQuestion: VS Code shows the question on Telegram/);
  assert.doesNotMatch(PROMPTS_SESSION_NOTE, /number the options/);
  assert.doesNotMatch(PROMPTS_SESSION_NOTE, /["<>&|^%!]/);
});

test('a session can be resumed once it wrote a transcript, in any project folder', () => {
  const projects = dir();
  assert.ok(!transcriptExists(projects, 'abc'));
  fs.mkdirSync(path.join(projects, 'd--work'));
  fs.writeFileSync(path.join(projects, 'd--work', 'abc.jsonl'), '{}\n');
  assert.ok(transcriptExists(projects, 'abc'));
  assert.ok(!transcriptExists(projects, 'abd'));
  assert.ok(!transcriptExists(path.join(projects, 'missing'), 'abc'));
});

// Transcript lines shaped as Claude Code writes them for the Telegram session.
const tg = (chat: string) =>
  JSON.stringify({
    type: 'user',
    isMeta: true,
    message: { role: 'user', content: `<channel source="plugin:telegram:telegram" chat_id="${chat}" message_id="1" user="u" user_id="${chat}" ts="2026-12-10T16:37:12.000Z">\nhi\n</channel>` },
  });
const step = (name: string) => JSON.stringify({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name, input: {} }] } });
const toolResult = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] } });
const answered = JSON.stringify({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'x' }] } });
const typed = JSON.stringify({ type: 'user', message: { content: 'fix it' } });
const reminder = JSON.stringify({ type: 'user', isMeta: true, message: { content: '<system-reminder>x</system-reminder>' } });
const REPLY = 'mcp__plugin_telegram_telegram__reply';
const typingIn = (...lines: string[]) => typingChat(lines.join('\n') + '\n');

test('"typing…" shows while Claude works on a Telegram message, and stops once it answered there', () => {
  assert.equal(typingIn(answered, tg('42')), '42'); // just arrived
  assert.equal(typingIn(tg('42'), reminder, step('Bash')), '42');
  assert.equal(typingIn(tg('42'), step('Bash'), toolResult), '42');
  assert.equal(typingIn(tg('42'), step(REPLY)), undefined); // answered: the turn is ending
  assert.equal(typingIn(tg('42'), step(REPLY), toolResult), undefined);
  assert.equal(typingIn(tg('42'), step(REPLY), toolResult, step('Read')), '42'); // a word on the way, then more work
  assert.equal(typingIn(tg('42'), step('Bash'), toolResult, answered), undefined);
});

test('no "typing…" for a turn begun in the terminal, and subagent lines do not count', () => {
  assert.equal(typingIn(tg('42'), answered, typed, step('Bash')), undefined);
  assert.equal(typingIn('{"cut line'), undefined);
  const subagent = JSON.stringify({ type: 'assistant', isSidechain: true, message: { stop_reason: 'end_turn', content: [] } });
  assert.equal(typingIn(tg('42'), step('Task'), subagent), '42');
});

test('a transcript is found in whichever project folder holds it', () => {
  const projects = dir();
  assert.equal(transcriptFile(projects, 'abc'), undefined);
  fs.mkdirSync(path.join(projects, 'd--work'));
  fs.writeFileSync(path.join(projects, 'd--work', 'abc.jsonl'), '');
  assert.equal(transcriptFile(projects, 'abc'), path.join(projects, 'd--work', 'abc.jsonl'));
  assert.equal(transcriptFile(path.join(projects, 'missing'), 'abc'), undefined);
});

test('a person is named with their username when they have one', () => {
  assert.equal(personName({ id: 1, is_bot: false, first_name: 'An', last_name: 'Lê', username: 'an' }), 'An Lê (@an)');
  assert.equal(personName({ id: 1, is_bot: false, first_name: '' }), 'Someone');
});

test('anyone counts as allowed only with someone in allowFrom and direct messages on', () => {
  assert.ok(anyoneAllowed({ dmPolicy: 'allowlist', allowFrom: ['1'] }));
  assert.ok(anyoneAllowed({ dmPolicy: 'pairing', allowFrom: ['1'] }));
  assert.ok(!anyoneAllowed({ dmPolicy: 'allowlist', allowFrom: [] }));
  assert.ok(!anyoneAllowed({ dmPolicy: 'allowlist', allowFrom: ['', 2 as unknown as string] }));
  assert.ok(!anyoneAllowed({ dmPolicy: 'disabled', allowFrom: ['1'] }));
  assert.ok(!anyoneAllowed({}));
  assert.deepEqual(allowedIds({ allowFrom: ['1', '', 3 as unknown as string, '4'] }), ['1', '4']);
});

test('taking someone off the allowlist keeps the rest of access.json', () => {
  const a = { dmPolicy: 'allowlist', allowFrom: ['1', '2'], groups: { g: {} }, pending: {} };
  assert.deepEqual(disallowSender(a, '1'), { ...a, allowFrom: ['2'] });
  assert.deepEqual(disallowSender(a, '9').allowFrom, ['1', '2']);
  assert.deepEqual(disallowSender({}, '1'), { allowFrom: [] });
});

test('the Telegram row warns about the first problem: token, failed session, other window, nobody allowed', () => {
  const ok = { running: false, failed: false, allowed: true };
  assert.equal(telegramWarn(ok), undefined);
  assert.equal(telegramWarn({ ...ok, allowed: false }), 'nobodyAllowed');
  assert.equal(telegramWarn({ ...ok, allowed: false, otherPid: 42 }), 'otherSession');
  assert.equal(telegramWarn({ ...ok, allowed: false, otherPid: 42, failed: true }), 'failed');
  assert.equal(telegramWarn({ ...ok, allowed: false, otherPid: 42, failed: true, rejected: true }), 'rejected');
  // While this window's session runs, the process in bot.pid is its own.
  assert.equal(telegramWarn({ ...ok, running: true, otherPid: 42 }), undefined);
});


test('a masked token shows the bot number and a few characters of the secret only', () => {
  assert.equal(maskToken(TOKEN), '123456789:AAA••••••••AAA');
  assert.equal(maskToken('1:abcdefghijKLM'), '1:abc••••••••KLM');
  assert.equal(maskToken('1:abc'), '1:abc••••••••');
  assert.equal(maskToken('nocolon'), '••••••••');
  assert.ok(!maskToken(`123456789:${'x'.repeat(10)}SECRETPART${'y'.repeat(15)}`).includes('SECRET'));
});

const BOT_B = `987654321:${'B'.repeat(35)}`;

test('a bot is known by its number, which a new token keeps', () => {
  assert.equal(botId(TOKEN), '123456789');
  assert.equal(botId('nocolon'), '');
});

test('saving a bot puts it in use; saving it again replaces its token and keeps when it was used', () => {
  let s: SavedBots = { bots: [] };
  s = withBot(s, { id: '123456789', token: TOKEN, username: 'a_bot' });
  s = withBot(s, { id: '987654321', token: BOT_B, username: 'b_bot', name: 'B' });
  assert.equal(s.active, '987654321');
  assert.equal(s.bots.length, 2);
  s = { ...s, bots: s.bots.map((b) => (b.id === '123456789' ? { ...b, usedAt: 5 } : b)) };
  const renewed = `123456789:${'C'.repeat(35)}`;
  s = withBot(s, { id: '123456789', token: renewed, username: 'a_bot', name: 'A' });
  assert.equal(s.active, '123456789');
  assert.deepEqual(s.bots[0], { id: '123456789', token: renewed, username: 'a_bot', name: 'A', usedAt: 5 });
  assert.equal(s.bots.length, 2);
});

test('removing the bot in use leaves none in use', () => {
  const s: SavedBots = { active: '1', bots: [{ id: '1', token: TOKEN, username: 'a' }, { id: '2', token: BOT_B, username: 'b' }] };
  assert.deepEqual(withoutBot(s, '1'), { active: undefined, bots: [s.bots[1]] });
  assert.deepEqual(withoutBot(s, '2'), { active: '1', bots: [s.bots[0]] });
});

test('saved bots are read back, and the one bot kept before becomes the bot in use', () => {
  const raw = JSON.stringify({ active: '987654321', bots: [{ token: TOKEN, username: 'a' }, { token: BOT_B, username: 'b', usedAt: 7 }, { token: 'bad', username: 'c' }] });
  assert.deepEqual(parseBots(raw), {
    active: '987654321',
    bots: [
      { id: '123456789', token: TOKEN, username: 'a', name: undefined, usedAt: undefined },
      { id: '987654321', token: BOT_B, username: 'b', name: undefined, usedAt: 7 },
    ],
  });
  assert.equal(parseBots(JSON.stringify({ active: 'gone', bots: [] })).active, undefined);
  const legacy = JSON.stringify({ token: TOKEN, username: 'a', name: 'A' });
  assert.deepEqual(parseBots(undefined, legacy), { active: '123456789', bots: [{ id: '123456789', token: TOKEN, username: 'a', name: 'A', usedAt: undefined }] });
  assert.deepEqual(parseBots('{oops', '[]'), { bots: [] });
  assert.deepEqual(parseBots(undefined, undefined), { bots: [] });
});

test('the first bot keeps the plugin folder, and every other bot has its own beside it', () => {
  const env = { TELEGRAM_STATE_DIR: path.join('/s', 'telegram') };
  assert.equal(botStateDir('1', '1', env), path.join('/s', 'telegram'));
  assert.equal(botStateDir('1', undefined, env), path.join('/s', 'telegram'));
  assert.equal(botStateDir('2', '1', env), `${path.join('/s', 'telegram')}-2`);
});

test('the official installers of Claude Code and Bun run through PowerShell on Windows, curl and bash elsewhere', () => {
  const win = installerCommand('claude', 'win32', { SystemRoot: 'D:\\Win' });
  assert.equal(win.file, path.join('D:\\Win', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  assert.deepEqual(win.args.slice(-2), ['-Command', 'irm https://claude.ai/install.ps1 | iex']);
  assert.ok(win.args.includes('-NonInteractive'), 'never waits for an answer');
  assert.equal(installerCommand('bun', 'win32', {}).args.at(-1), 'irm https://bun.sh/install.ps1 | iex');
  assert.ok(installerCommand('bun', 'win32', {}).file.startsWith(path.join('C:\\Windows', 'System32')), 'Windows folder by default');
  assert.deepEqual(installerCommand('claude', 'linux', {}), { file: '/bin/bash', args: ['-c', 'curl -fsSL https://claude.ai/install.sh | bash'] });
  assert.deepEqual(installerCommand('bun', 'darwin', {}), { file: '/bin/bash', args: ['-c', 'curl -fsSL https://bun.sh/install | bash'] });
});

/** A node program for runInstaller to run, its output in lines. */
const nodeRun = (code: string) => ({ file: process.execPath, args: ['-e', code] });
const lines = () => {
  const out: string[] = [];
  return { out, log: { info: (l: string) => out.push(l.trim()) } };
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('an installer that works: its output goes to the log', async () => {
  const { out, log } = lines();
  await runInstaller(nodeRun('console.log("Downloading"); console.log("\\x1b[32mDone\\x1b[0m")'), 'Bun', log);
  assert.deepEqual(out, ['Downloading', 'Done'], 'without colours');
});

test('an installer that fails: the error ends with its last line', async () => {
  const { log } = lines();
  await assert.rejects(runInstaller(nodeRun('console.error("no network"); process.exit(3)'), 'Bun', log), /^Error: Could not install Bun: no network$/);
  await assert.rejects(runInstaller(nodeRun('process.exit(4)'), 'Bun', log), /Could not install Bun \(exit code 4\)/);
});

test('Cancel stops an installer under way, and the program ends', async () => {
  const { out, log } = lines();
  const stop = new AbortController();
  const run = runInstaller(nodeRun('console.log(process.pid); setTimeout(() => {}, 60000)'), 'Claude Code', log, stop.signal);
  for (let i = 0; i < 100 && !out.length; i++) await new Promise((r) => setTimeout(r, 50));
  const pid = Number(out[0]);
  assert.ok(pid > 0 && alive(pid), 'it runs');
  const t = Date.now();
  stop.abort();
  await assert.rejects(run, new RegExp(`^Error: ${INSTALL_CANCELLED.replace('.', '\\.')}$`));
  assert.ok(Date.now() - t < 1000, 'at once');
  for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(alive(pid), false, 'the installer ended');
});

test('Cancel before an installer starts: it does not run', async () => {
  const { out, log } = lines();
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(runInstaller(nodeRun('console.log("ran")'), 'Bun', log, stop.signal), /Cancelled/);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(out, []);
});

test('an installer that takes too long is stopped', async () => {
  const { log } = lines();
  await assert.rejects(runInstaller(nodeRun('setTimeout(() => {}, 60000)'), 'Bun', log, undefined, 300), /Installing Bun took too long/);
});
