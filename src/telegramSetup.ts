import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { TURN_ENDS } from './busy';
import { findOnPath, pathKey } from './claudePath';
import { killTree } from './signin';

// The files of Claude Code's telegram plugin (Channels), Bun, which runs it, and the bits of Telegram's Bot API the
// extension needs. Nothing here uses VS Code, so the tests can run it.

/** The plugin, as Claude Code names it, and the channel that runs it in a session. */
export const TELEGRAM_PLUGIN = 'telegram@claude-plugins-official';
export const TELEGRAM_CHANNEL = `plugin:${TELEGRAM_PLUGIN}`;
/** Where the plugin comes from, for when Claude Code does not know that marketplace yet. */
export const TELEGRAM_MARKETPLACE = 'anthropics/claude-plugins-official';
/** The variable the plugin's server reads the bot token from; a real variable wins over its .env file. */
export const BOT_TOKEN_VAR = 'TELEGRAM_BOT_TOKEN';
/** A token left by an earlier setup by hand, outside the plugin's .env, so other sessions did not run the bot too. */
const LOOSE_TOKEN_FILE = 'bot-token';

/** Claude Code's folder as claude run in a VS Code terminal finds it. */
export function claudeHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

/** The plugin's state folder (access.json, .env, bot.pid), worked out as its server does. */
export function telegramStateDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.TELEGRAM_STATE_DIR || path.join(claudeHome(env), 'channels', 'telegram');
}

// ------------------------------------------------------------------ saved bots

/** A bot kept in VS Code: its token, its names on Telegram, and when a session last ran on it. */
export interface SavedBot {
  /** The bot's number, the part of its token before the colon: it stays when the token is replaced. */
  id: string;
  token: string;
  username: string;
  name?: string;
  usedAt?: number;
}

/** Every saved bot, and the one in use: only that one runs, in the Telegram session. */
export interface SavedBots {
  active?: string;
  bots: SavedBot[];
}

/** The bot's number in a token. */
export function botId(token: string): string {
  return token.slice(0, Math.max(0, token.indexOf(':')));
}

/** s with b saved and in use. A bot already saved (the same number) takes b's token and names, and keeps the rest. */
export function withBot(s: SavedBots, b: SavedBot): SavedBots {
  const had = s.bots.some((x) => x.id === b.id);
  return { active: b.id, bots: had ? s.bots.map((x) => (x.id === b.id ? { ...x, token: b.token, username: b.username, name: b.name } : x)) : [...s.bots, b] };
}

/** s without the bot id; with none in use if it was the one. */
export function withoutBot(s: SavedBots, id: string): SavedBots {
  return { active: s.active === id ? undefined : s.active, bots: s.bots.filter((x) => x.id !== id) };
}

/**
 * The saved bots, from their secret (raw), else from the one bot the first Telegram release kept (legacy:
 * { token, username, name }), which is then the bot in use. Anything unreadable is left out.
 */
export function parseBots(raw: string | undefined, legacy?: string): SavedBots {
  const read = (s: string | undefined): unknown => {
    try {
      return s ? JSON.parse(s) : undefined;
    } catch {
      return undefined;
    }
  };
  const bot = (x: unknown): SavedBot | undefined => {
    const b = x as Partial<SavedBot> | null;
    if (!b || typeof b.token !== 'string' || typeof b.username !== 'string' || !isPlausibleBotToken(b.token)) return undefined;
    return {
      id: botId(b.token),
      token: b.token,
      username: b.username,
      name: typeof b.name === 'string' ? b.name : undefined,
      usedAt: typeof b.usedAt === 'number' ? b.usedAt : undefined,
    };
  };
  const s = read(raw) as { active?: unknown; bots?: unknown } | undefined;
  if (s && Array.isArray(s.bots)) {
    const bots = s.bots.map(bot).filter((b): b is SavedBot => !!b);
    return { active: bots.some((b) => b.id === s.active) ? (s.active as string) : undefined, bots };
  }
  const old = bot(read(legacy));
  return old ? { active: old.id, bots: [old] } : { bots: [] };
}

/**
 * The plugin's state folder for a bot (the TELEGRAM_STATE_DIR of its session): who may message it, and which process
 * reads its messages. The first bot saved keeps the plugin's own folder, so who was allowed before stays; every other
 * bot has a folder of its own beside it.
 */
export function botStateDir(id: string, firstId: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const base = telegramStateDir(env);
  return !firstId || id === firstId ? base : `${base}-${id}`;
}

/** A bot token from @BotFather: the bot's number, a colon, then the secret. */
export function isPlausibleBotToken(t: string): boolean {
  return /^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(t);
}

/** Whether Claude Code has the plugin installed, from its list of installed plugins. */
export function pluginInstalled(home: string): boolean {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(home, 'plugins', 'installed_plugins.json'), 'utf8')) as { plugins?: Record<string, unknown> };
    const installs = list.plugins?.[TELEGRAM_PLUGIN];
    return Array.isArray(installs) && installs.length > 0;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ the plugin's own commands

/**
 * Given to the Telegram session's terminal only. The plugin, patched by pluginWithoutOwnCommands, then leaves /start,
 * /help and /status to the session as plain messages, which the extension answers: the plugin's answers explain
 * pairing codes, which the extension does not use. Run anywhere else, the plugin answers them as before.
 */
export const OWN_COMMANDS_VAR = 'CLAUDE_ACCOUNTS_TELEGRAM';
const OWN_COMMANDS = ['start', 'help', 'status'];
const OWN_COMMANDS_OFF = `process.env.${OWN_COMMANDS_VAR}`;

/**
 * The plugin's server.ts with /start, /help and /status off where OWN_COMMANDS_VAR is set. Undefined when they are
 * off already, or when its code is not as expected (each command registered once, as bot.command('start', …)).
 */
export function pluginWithoutOwnCommands(src: string): string | undefined {
  if (src.includes(OWN_COMMANDS_OFF)) return undefined;
  let out = src;
  for (const c of OWN_COMMANDS) {
    const from = `bot.command('${c}', `;
    if (out.split(from).length !== 2) return undefined;
    out = out.replace(from, `if (!${OWN_COMMANDS_OFF}) bot.command('${c}', `);
  }
  return out;
}

// ------------------------------------------------------------------ prompts and questions on Telegram

/**
 * Given to the Telegram session's terminal only, when VS Code shows the session's permission prompts and questions on
 * Telegram (see telegramPrompts.ts): the address of VS Code's prompt server, and the key it asks for. The plugin,
 * patched by pluginWithVsCodePrompts, then hands VS Code the prompts Claude Code relays to it, the presses of VS Code's
 * buttons, and a message that answers a question. Run anywhere else, the plugin works as before.
 */
export const PROMPTS_VAR = 'CLAUDE_ACCOUNTS_PROMPTS';
export const PROMPTS_KEY_VAR = 'CLAUDE_ACCOUNTS_PROMPTS_KEY';
const PROMPTS_ON = `process.env.${PROMPTS_VAR}`;
/** The data of VS Code's buttons starts with this; the plugin's own start with perm:. */
export const PROMPT_BUTTON_PREFIX = 'vsc:';

/** Where each piece goes in the plugin's server.ts: after (or before) a line that must be there once. */
const PROMPT_HOOKS: ReadonlyArray<{ at: string; before?: true; add: string }> = [
  // A prompt Claude Code relays: VS Code shows it with every choice. The plugin's Allow and Deny only if VS Code does not.
  { at: '    const { request_id, tool_name, description, input_preview } = params\n', add: `    if (${PROMPTS_ON} && await vscodeTakes('relay', params)) return\n` },
  // A press of one of VS Code's buttons.
  {
    at: '  const data = ctx.callbackQuery.data\n',
    add:
      `  if (${PROMPTS_ON} && data.startsWith('${PROMPT_BUTTON_PREFIX}')) {\n` +
      `    await ctx.answerCallbackQuery({ text: await vscodeSays('button', { data, from: String(ctx.from.id) }) }).catch(() => {})\n` +
      `    return\n` +
      `  }\n`,
  },
  // A message while a question waits: it is the answer, and does not reach Claude a second time.
  {
    at: '  const permMatch = PERMISSION_REPLY_RE.exec(text)\n',
    before: true,
    add: `  if (${PROMPTS_ON} && !downloadImage && !attachment && await vscodeTakes('text', { from: String(from.id), chat: chat_id, text })) return\n`,
  },
];

const PROMPT_HELPERS = [
  '',
  '// Added by Claude Auto Switcher (VS Code). Only where CLAUDE_ACCOUNTS_PROMPTS is set, which VS Code gives its Telegram',
  "// session alone: VS Code shows that session's permission prompts and questions here, with all their choices.",
  'function vscodeCall(what: string, body: unknown): Promise<Response | undefined> {',
  `  return fetch(${PROMPTS_ON} + '/' + what, {`,
  "    method: 'POST',",
  `    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.${PROMPTS_KEY_VAR} },`,
  '    body: JSON.stringify(body),',
  '    signal: AbortSignal.timeout(10000),',
  '  }).catch(() => undefined)',
  '}',
  'async function vscodeTakes(what: string, body: unknown): Promise<boolean> {',
  '  return (await vscodeCall(what, body))?.status === 200',
  '}',
  'async function vscodeSays(what: string, body: unknown): Promise<string> {',
  '  const res = await vscodeCall(what, body)',
  "  return res ? (await res.text().catch(() => '')).slice(0, 190) : 'VS Code did not answer.'",
  '}',
  '',
].join('\n');

/**
 * The plugin's server.ts handing prompts, button presses and answers to VS Code where PROMPTS_VAR is set (see there).
 * Undefined when it does already, or when its code is not as expected: then nothing is changed, as one piece missing
 * would leave prompts that nobody can answer on Telegram.
 */
export function pluginWithVsCodePrompts(src: string): string | undefined {
  if (src.includes(PROMPTS_ON)) return undefined;
  let out = src;
  for (const p of PROMPT_HOOKS) {
    if (out.split(p.at).length !== 2) return undefined;
    out = out.replace(p.at, p.before ? p.add + p.at : p.at + p.add);
  }
  return out.replace(/\n*$/, '\n') + PROMPT_HELPERS;
}

/**
 * Turns the plugin's own commands off in each install of it (see pluginWithoutOwnCommands), once per version: an
 * update brings a new folder, patched when the session next starts. 'done': patched now. 'already': it was.
 * 'unknown': no install, or code not as expected; the plugin's own answers stay.
 */
export function patchPlugin(home: string): 'done' | 'already' | 'unknown' {
  return patchInstalls(home, OWN_COMMANDS_OFF, pluginWithoutOwnCommands);
}

/** Lets VS Code show the session's prompts and questions (see pluginWithVsCodePrompts), as patchPlugin does. */
export function patchPluginPrompts(home: string): 'done' | 'already' | 'unknown' {
  return patchInstalls(home, PROMPTS_ON, pluginWithVsCodePrompts);
}

/** Applies patch to the server.ts of each install of the plugin that lacks marker. */
function patchInstalls(home: string, marker: string, patch: (src: string) => string | undefined): 'done' | 'already' | 'unknown' {
  let installs: unknown;
  try {
    installs = (JSON.parse(fs.readFileSync(path.join(home, 'plugins', 'installed_plugins.json'), 'utf8')) as { plugins?: Record<string, unknown> }).plugins?.[TELEGRAM_PLUGIN];
  } catch {
    return 'unknown';
  }
  const dirs = (Array.isArray(installs) ? installs : []).map((i) => (i as { installPath?: unknown })?.installPath).filter((p): p is string => typeof p === 'string');
  let result: 'done' | 'already' | 'unknown' = 'unknown';
  for (const dir of dirs) {
    const file = path.join(dir, 'server.ts');
    let src: string;
    try {
      src = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (src.includes(marker)) {
      if (result === 'unknown') result = 'already';
      continue;
    }
    const out = patch(src);
    if (!out) continue;
    fs.writeFileSync(file, out);
    result = 'done';
  }
  return result;
}

// ------------------------------------------------------------------ access.json

/** Who may message the bot (access.json). The plugin keeps more in it; every key is kept as it is. */
export interface Access {
  dmPolicy?: string;
  allowFrom?: string[];
  groups?: Record<string, unknown>;
  pending?: Record<string, unknown>;
  [key: string]: unknown;
}

export function readAccess(dir: string): Access {
  try {
    const a = JSON.parse(fs.readFileSync(path.join(dir, 'access.json'), 'utf8')) as unknown;
    return a && typeof a === 'object' && !Array.isArray(a) ? (a as Access) : {};
  } catch {
    return {};
  }
}

/** The Telegram user ids allowed to message the bot, when strangers are turned away (dmPolicy allowlist). */
export function allowedSenders(a: Access): string[] {
  return a.dmPolicy === 'allowlist' && Array.isArray(a.allowFrom) ? a.allowFrom.filter((x) => typeof x === 'string') : [];
}

/** The Telegram user ids in allowFrom, whatever the policy. */
export function allowedIds(a: Access): string[] {
  return Array.isArray(a.allowFrom) ? a.allowFrom.filter((x): x is string => typeof x === 'string' && x !== '') : [];
}

/** Whether anyone may message the bot: someone in allowFrom, with direct messages not turned off. */
export function anyoneAllowed(a: Access): boolean {
  return a.dmPolicy !== 'disabled' && allowedIds(a).length > 0;
}

/** a without id in allowFrom; the rest stays as it is. */
export function disallowSender(a: Access, id: string): Access {
  return { ...a, allowFrom: (Array.isArray(a.allowFrom) ? a.allowFrom : []).filter((x) => x !== id) };
}

/** Something wrong with the Telegram bot or its session, which the Telegram row of the Accounts view shows. */
export type TelegramWarn = 'rejected' | 'failed' | 'otherSession' | 'nobodyAllowed';

/**
 * What the Telegram row warns about, the first that applies: Telegram turned the bot token down (rejected), this
 * window's session stopped with an error (failed: its terminal is still open, with the error), another window's session
 * holds the bot (otherPid: the live process in bot.pid; while this window's session runs, that is its own), nobody may
 * message the bot.
 */
export function telegramWarn(s: { rejected?: boolean; running: boolean; failed: boolean; allowed: boolean; otherPid?: number }): TelegramWarn | undefined {
  if (s.rejected) return 'rejected';
  if (s.failed) return 'failed';
  if (!s.running && s.otherPid !== undefined) return 'otherSession';
  if (!s.allowed) return 'nobodyAllowed';
  return undefined;
}

/** a with id allowed and everyone else turned away silently (allowlist): no pairing code is sent to strangers. */
export function allowSender(a: Access, id: string): Access {
  const allowFrom = (Array.isArray(a.allowFrom) ? a.allowFrom : []).filter((x) => typeof x === 'string' && x !== id);
  return { ...a, dmPolicy: 'allowlist', allowFrom: [...allowFrom, id], groups: a.groups ?? {}, pending: a.pending ?? {} };
}

/** Writes access.json whole, through a temporary file: the plugin reads it again on every message. */
export function writeAccess(dir: string, a: Access): void {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'access.json');
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(a, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// ------------------------------------------------------------------ a token saved before

/** The bot token in the plugin's .env (where /telegram:configure saves it) or in a bot-token file, if any. */
export function findSavedBotToken(dir: string): { token: string; file: string } | undefined {
  const env = path.join(dir, '.env');
  try {
    for (const line of fs.readFileSync(env, 'utf8').split(/\r?\n/)) {
      const m = /^\s*TELEGRAM_BOT_TOKEN\s*=\s*["']?([^"'\s]+)["']?\s*$/.exec(line);
      if (m && isPlausibleBotToken(m[1])) return { token: m[1], file: env };
    }
  } catch {
    /* no .env */
  }
  const loose = path.join(dir, LOOSE_TOKEN_FILE);
  try {
    const token = fs.readFileSync(loose, 'utf8').trim();
    if (isPlausibleBotToken(token)) return { token, file: loose };
  } catch {
    /* none */
  }
  return undefined;
}

/**
 * Takes the bot token out of the plugin's folder once VS Code keeps it: the TELEGRAM_BOT_TOKEN line of .env (the file
 * goes when nothing else is left in it) and the bot-token file. With the token in .env, every Claude session (each tab
 * in VS Code) would start the bot, and they would take each other's messages. Returns the files changed.
 */
export function forgetSavedBotToken(dir: string): string[] {
  const changed: string[] = [];
  const env = path.join(dir, '.env');
  try {
    const lines = fs.readFileSync(env, 'utf8').split(/\r?\n/);
    const kept = lines.filter((l) => !/^\s*TELEGRAM_BOT_TOKEN\s*=/.test(l));
    if (kept.length !== lines.length) {
      if (kept.some((l) => l.trim())) fs.writeFileSync(env, kept.join('\n'));
      else fs.rmSync(env, { force: true });
      changed.push(env);
    }
  } catch {
    /* no .env */
  }
  const loose = path.join(dir, LOOSE_TOKEN_FILE);
  if (fs.existsSync(loose)) {
    fs.rmSync(loose, { force: true });
    changed.push(loose);
  }
  return changed;
}

// ------------------------------------------------------------------ the poller

/**
 * The process id of the plugin server that polls Telegram now (bot.pid), if that process is alive. Telegram lets one
 * process at a time read a bot's messages. The plugin replaces an old one only where `ps` exists, so not on Windows.
 */
export function livePoller(dir: string): number | undefined {
  let pid: number;
  try {
    pid = parseInt(fs.readFileSync(path.join(dir, 'bot.pid'), 'utf8'), 10);
  } catch {
    return undefined;
  }
  if (!(pid > 1) || pid === process.pid) return undefined;
  try {
    process.kill(pid, 0);
    return pid;
  } catch (e) {
    // EPERM: alive, but someone else's.
    return (e as NodeJS.ErrnoException).code === 'EPERM' ? pid : undefined;
  }
}

// ------------------------------------------------------------------ starts that failed in other sessions

/** The plugin's MCP server, as Claude Code names it. */
export const TELEGRAM_MCP_SERVER = 'plugin:telegram:telegram';

/**
 * Takes the plugin's server off Claude Code's list of servers that need a login (mcp-needs-auth-cache.json), so the
 * session about to start runs it. Every other Claude session (each tab in VS Code) starts the plugin's server too; it
 * fails there, without the token and often without Bun, and Claude Code then lists it and skips it in the sessions that
 * start next. Returns whether it was listed.
 */
export function forgetFailedStart(home: string): boolean {
  const file = path.join(home, 'mcp-needs-auth-cache.json');
  let cache: unknown;
  try {
    cache = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return false;
  }
  if (!cache || typeof cache !== 'object' || Array.isArray(cache) || !(TELEGRAM_MCP_SERVER in cache)) return false;
  const rest = { ...(cache as Record<string, unknown>) };
  delete rest[TELEGRAM_MCP_SERVER];
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(rest));
  fs.renameSync(tmp, file);
  return true;
}

// ------------------------------------------------------------------ Bun

/**
 * The folder of the bun program: on env's PATH, else where its installers put it. VS Code keeps the PATH it started
 * with, so a Bun installed since (winget changes PATH only for new programs) is found in its own folder.
 */
export function findBunDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = os.homedir()): string | undefined {
  const onPath = findOnPath('bun', env, platform);
  if (onPath) return path.dirname(onPath);
  const exe = platform === 'win32' ? 'bun.exe' : 'bun';
  const dirs = [env.BUN_INSTALL ? path.join(env.BUN_INSTALL, 'bin') : '', path.join(home, '.bun', 'bin')];
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const packages = path.join(local, 'Microsoft', 'WinGet', 'Packages');
    dirs.push(path.join(local, 'Microsoft', 'WinGet', 'Links'));
    try {
      for (const d of fs.readdirSync(packages)) if (d.startsWith('Oven-sh.Bun_')) dirs.push(path.join(packages, d, 'bun-windows-x64'));
    } catch {
      /* winget never ran */
    }
    dirs.push(path.join(home, 'scoop', 'shims'));
  } else {
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin');
  }
  return dirs.find((d) => d && fs.existsSync(path.join(d, exe)));
}

/** env's PATH with dir first, for a session that must find bun. */
export function pathWith(env: NodeJS.ProcessEnv, dir: string): { key: string; value: string } {
  const key = pathKey(env);
  const rest = (env[key] ?? '').split(path.delimiter).filter((p) => p && path.resolve(p) !== path.resolve(dir));
  return { key, value: [dir, ...rest].join(path.delimiter) };
}

/** The command that installs Bun, for a terminal. */
export function bunInstallCommand(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'winget install --id Oven-sh.Bun -e' : 'curl -fsSL https://bun.sh/install | bash';
}

// ------------------------------------------------------------------ what Telegram remote needs

/** What Telegram remote needs on this computer: claude, Bun to run the plugin, and the plugin. */
export type TelegramNeed = 'claude' | 'bun' | 'plugin';

/** In the order they are installed: the plugin is installed through claude. */
export const TELEGRAM_NEEDS: readonly TelegramNeed[] = ['claude', 'bun', 'plugin'];

/**
 * The program and arguments that install Claude Code or Bun with their own installers, with no terminal: PowerShell on
 * Windows, curl and bash elsewhere. Claude Code goes to ~/.local/bin (installedClaudeDir), Bun to ~/.bun/bin (findBunDir).
 */
export function installerCommand(
  what: 'claude' | 'bun',
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): { file: string; args: string[] } {
  if (platform === 'win32') {
    const url = what === 'claude' ? 'https://claude.ai/install.ps1' : 'https://bun.sh/install.ps1';
    const ps = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return { file: ps, args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `irm ${url} | iex`] };
  }
  const url = what === 'claude' ? 'https://claude.ai/install.sh' : 'https://bun.sh/install';
  return { file: '/bin/bash', args: ['-c', `curl -fsSL ${url} | bash`] };
}

/** What runInstaller says when it was stopped: set-up shows no error for it. */
export const INSTALL_CANCELLED = 'Cancelled.';

/**
 * Runs an installer with no window, its output in the log. Throws with its last line when it fails or takes too long,
 * and with INSTALL_CANCELLED when signal stops it: it ends then, with whatever it started (a download, say).
 */
export function runInstaller(
  cmd: { file: string; args: string[] },
  name: string,
  log: { info(line: string): void },
  signal?: AbortSignal,
  timeoutMs = 5 * 60_000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error(INSTALL_CANCELLED));
    let tail = '';
    let done = false;
    // Its own process group elsewhere than Windows, so that killTree ends curl and bash together.
    const child = spawn(cmd.file, cmd.args, { windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    const end = (e?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      if (e) reject(e);
      else resolve();
    };
    const stop = () => {
      killTree(child);
      end(new Error(INSTALL_CANCELLED));
    };
    const timer = setTimeout(() => {
      killTree(child);
      end(new Error(`Installing ${name} took too long.`));
    }, timeoutMs);
    signal?.addEventListener('abort', stop, { once: true });
    const take = (d: Buffer) => {
      // Without the colours installers print.
      const text = d.toString('utf8').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
      tail = (tail + text).slice(-2000);
      for (const line of text.split(/\r?\n/)) if (line.trim()) log.info(`  ${line.trim()}`);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (e) => end(new Error(`Could not install ${name}: ${e.message}`)));
    child.on('close', (code) => {
      if (code === 0) return end();
      const last = tail.trim().split(/\r?\n/).pop()?.trim();
      end(new Error(`Could not install ${name}${last ? `: ${last}` : ` (exit code ${code})`}`));
    });
  });
}

// ------------------------------------------------------------------ the session

/**
 * The arguments of claude for the Telegram session: the channel, and its own session id, so that after a switch it
 * starts again in the same chat (resume: the chat has a transcript to go on from). promptsSettings: the settings file
 * with the hook that hands VS Code each permission prompt and question (see telegramPrompts.ts), which then shows them
 * on Telegram. Without it, no AskUserQuestion: its choices would show only in the terminal, where nobody on Telegram
 * sees them, and the session would wait there.
 */
export function sessionArgs(sessionId: string, resume: boolean, promptsSettings?: string): string[] {
  const chat = ['--channels', TELEGRAM_CHANNEL, resume ? '--resume' : '--session-id', sessionId];
  if (promptsSettings) return [...chat, '--settings', promptsSettings, '--append-system-prompt', PROMPTS_SESSION_NOTE];
  return [...chat, '--disallowedTools', 'AskUserQuestion', '--append-system-prompt', SESSION_NOTE];
}

/**
 * Claude answers Telegram with the plugin's reply tool, which the terminal and the Claude Code panel show only as a
 * call that was "sent": it writes the answer in the chat too, to be read there.
 */
export const SHOW_REPLIES =
  'When you answer a Telegram message with the reply tool, also write the same answer as plain text in this chat, so it can be read here too.';

/**
 * Where VS Code does not show the session's questions on Telegram, the plugin passes on only the permission prompts
 * Claude Code relays to it, with Allow and Deny: Claude asks its questions in a reply, numbered, and takes a number back.
 */
export const ASK_IN_REPLIES =
  'When you need the person on Telegram to choose, ask in a reply: number the options 1, 2, 3, say whether they may pick more than one, ' +
  'and take a number such as 2, several such as 1,3, or an answer in their own words. Then go on with what they chose.';

/** The commands the extension answers reach the session like any message: Claude leaves them be. */
export const LEAVE_COMMANDS =
  'A Telegram message that is only /switch, /next, /previous, /prev, /quota, /usage, /accounts, /menu, /start, /help or /status, with or without words after it, ' +
  'or only the words of a button VS Code put under the message box, which are Quota, Accounts, Previous, Next, Back, or an account name, ' +
  'each with a symbol next to it, is answered by VS Code itself: do not reply to it, and do nothing about it.';

/** Where VS Code shows the session's questions on Telegram, with a button for each choice. */
export const ASK_WITH_BUTTONS =
  'When you need the person on Telegram to choose, use AskUserQuestion: VS Code shows the question on Telegram, with a button for each choice, ' +
  'and brings back what they pick or type.';

/** Plain words only: a claude.cmd install runs through cmd.exe, which would take quotes, <, >, &, |, ^, ! and % as its own. */
export const SESSION_NOTE = `${SHOW_REPLIES} ${ASK_IN_REPLIES} ${LEAVE_COMMANDS}`;
/** SESSION_NOTE for a session whose prompts and questions VS Code shows on Telegram. Plain words only, as SESSION_NOTE. */
export const PROMPTS_SESSION_NOTE = `${SHOW_REPLIES} ${ASK_WITH_BUTTONS} ${LEAVE_COMMANDS}`;

/** Whether a session with this id wrote a transcript (<projects>/<folder>/<id>.jsonl): only then can it be resumed. */
export function transcriptExists(projectsDir: string, sessionId: string): boolean {
  return transcriptFile(projectsDir, sessionId) !== undefined;
}

/** The transcript of a session (<projects>/<folder>/<id>.jsonl), in whichever project folder it is. */
export function transcriptFile(projectsDir: string, sessionId: string): string | undefined {
  try {
    for (const d of fs.readdirSync(projectsDir, { withFileTypes: true })) {
      const file = path.join(projectsDir, d.name, `${sessionId}.jsonl`);
      if (d.isDirectory() && fs.existsSync(file)) return file;
    }
  } catch {
    /* no projects folder */
  }
  return undefined;
}

// ------------------------------------------------------------------ "typing…" while Claude works

/** The plugin's reply tool, as Claude Code names it in a transcript. */
const REPLY_TOOL = 'mcp__plugin_telegram_telegram__reply';
/** How the plugin hands Claude a message: <channel source="plugin:telegram:telegram" chat_id="…" …>text</channel>. */
const CHANNEL_MESSAGE = /<channel source="plugin:telegram:telegram" chat_id="([^"]+)"/;

interface TranscriptLine {
  type?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  isApiErrorMessage?: boolean;
  message?: { stop_reason?: string | null; content?: unknown };
}

/**
 * The Telegram chat to show "typing…" in, from the end of the Telegram session's transcript: the chat of the message
 * Claude is still working on. None when the turn is over, when it began with a prompt typed in the terminal, and when
 * Claude's last step was its answer on Telegram (the turn is ending; an answer sent clears "typing…" there). Claude
 * Code writes the plugin's messages as meta lines, which busy.turnState skips, so they are looked for here.
 */
export function typingChat(tail: string): string | undefined {
  const lines = tail.split('\n');
  let stepped = false; // a tool call after the last answer on Telegram: Claude goes on working
  for (let i = lines.length - 1; i >= 0; i--) {
    let o: TranscriptLine;
    try {
      o = JSON.parse(lines[i]) as TranscriptLine;
    } catch {
      continue; // an empty line, or the cut first line of a tail
    }
    if (!o || typeof o !== 'object' || o.isSidechain || o.isCompactSummary) continue;
    const content = o.message?.content;
    const parts = (typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []) as Array<{
      type?: string;
      text?: unknown;
      name?: unknown;
    }>;
    if (o.type === 'assistant') {
      const stop = o.message?.stop_reason;
      if (o.isApiErrorMessage || (typeof stop === 'string' && TURN_ENDS.has(stop))) return undefined;
      const tools = parts.filter((p) => p?.type === 'tool_use');
      if (tools.length && !stepped) {
        if (tools.some((p) => p.name === REPLY_TOOL)) return undefined;
        stepped = true;
      }
      continue;
    }
    if (o.type !== 'user') continue; // Claude Code's own records
    const text = parts.map((p) => (p?.type === 'text' && typeof p.text === 'string' ? p.text : '')).join('\n');
    const chat = CHANNEL_MESSAGE.exec(text)?.[1];
    if (chat) return chat;
    if (o.isMeta || parts.some((p) => p?.type === 'tool_result')) continue;
    return undefined; // a prompt typed in the terminal, or an interruption
  }
  return undefined;
}

// ------------------------------------------------------------------ /switch, /next, /previous, /quota, /accounts, /menu

/**
 * A command to the bot that the extension answers itself, typed or sent with one of its buttons. /prev is read as
 * previous, /usage as quota, the Back button as menu; /start, /help and /status, which the patched plugin passes on
 * (see OWN_COMMANDS_VAR), as help.
 */
export interface BotCommand {
  command: 'switch' | 'next' | 'previous' | 'quota' | 'accounts' | 'menu' | 'help';
  /** What follows the command: an account's number or name, or nothing. */
  arg: string;
  /** Sent with an account's button: arg is that account's whole name. */
  button?: boolean;
  chatId: string;
  messageId: string;
  /** Who sent it: their Telegram id. */
  userId: string;
  /** When it was sent, epoch ms. */
  at: number;
}

/**
 * The bot's command menu: only the commands the extension answers. The plugin's own (/start, /help, /status) explain
 * its pairing codes, which the extension does not use: a chat's own menu replaces the plugin's, so they do not show.
 */
export const BOT_MENU: ReadonlyArray<{ command: string; description: string }> = [
  { command: 'menu', description: 'Show the buttons: usage, accounts, next, previous' },
  { command: 'quota', description: 'Usage left on the Claude account in use' },
  { command: 'next', description: 'Switch to the next Claude account' },
  { command: 'previous', description: 'Switch to the previous Claude account' },
  { command: 'switch', description: 'Switch Claude account: a number or name, or the next one' },
  { command: 'accounts', description: 'List Claude accounts and their usage' },
];

/**
 * The words on the bot's buttons. A button sends its words as a message, which reaches the session like any other:
 * the plugin keeps button presses of its own kind (under a message) for itself, so these are keyboard buttons.
 */
export const BUTTONS = { quota: '📊 Quota', accounts: '📋 Accounts', previous: '⬅️ Previous', next: 'Next ➡️', back: '« Back' } as const;

/** The mark before an account's name on its button: in use, ready, out of usage, cannot be used. */
export const ACCOUNT_MARKS = { inUse: '✅', ready: '🔄', limited: '⏳', off: '⛔' } as const;
export type AccountMark = keyof typeof ACCOUNT_MARKS;

/** A keyboard of buttons under the message box, as Telegram's reply_markup takes it. */
export interface ReplyKeyboard {
  keyboard: Array<Array<{ text: string }>>;
  resize_keyboard: true;
  is_persistent: true;
  input_field_placeholder: string;
}

const keyboard = (rows: string[][]): ReplyKeyboard => ({
  keyboard: rows.map((r) => r.map((text) => ({ text }))),
  resize_keyboard: true,
  is_persistent: true,
  input_field_placeholder: 'Message Claude',
});

/** The buttons that stay under the message box: usage and accounts, then previous and next. */
export function mainKeyboard(): ReplyKeyboard {
  return keyboard([
    [BUTTONS.quota, BUTTONS.accounts],
    [BUTTONS.previous, BUTTONS.next],
  ]);
}

/** A button for each account, its state marked before its name, then Back. */
export function accountsKeyboard(accounts: ReadonlyArray<{ label: string; mark: AccountMark }>): ReplyKeyboard {
  return keyboard([...accounts.map((a) => [`${ACCOUNT_MARKS[a.mark]} ${a.label.trim()}`]), [BUTTONS.back]]);
}

/** A whole message from the plugin, as Claude Code writes it in a transcript. */
const CHANNEL_WHOLE = /^<channel source="plugin:telegram:telegram"([^>]*)>\n?([\s\S]*?)\n?<\/channel>$/;
const COMMAND = /^\/(switch|next|previous|prev|quota|usage|accounts|menu|start|help|status)(?:@\w+)?(?:\s+([\s\S]*))?$/i;
const COMMAND_NAMES: Record<string, BotCommand['command']> = { prev: 'previous', usage: 'quota', start: 'help', status: 'help' };
const BUTTON_COMMANDS = new Map<string, BotCommand['command']>([
  [BUTTONS.quota, 'quota'],
  [BUTTONS.accounts, 'accounts'],
  [BUTTONS.previous, 'previous'],
  [BUTTONS.next, 'next'],
  [BUTTONS.back, 'menu'],
]);
const ACCOUNT_BUTTON = new RegExp(`^(?:${Object.values(ACCOUNT_MARKS).join('|')})\\s+(\\S[\\s\\S]*)$`, 'u');

/** What a message to the bot asks of the extension: a command and what follows it, or undefined. */
function commandIn(text: string): Pick<BotCommand, 'command' | 'arg' | 'button'> | undefined {
  const t = text.trim();
  const named = BUTTON_COMMANDS.get(t);
  if (named) return { command: named, arg: '' };
  const account = ACCOUNT_BUTTON.exec(t);
  if (account) return { command: 'switch', arg: account[1].trim(), button: true };
  const cmd = COMMAND.exec(t);
  if (!cmd) return undefined;
  return { command: COMMAND_NAMES[cmd[1].toLowerCase()] ?? (cmd[1].toLowerCase() as BotCommand['command']), arg: (cmd[2] ?? '').trim() };
}

/** Whether a message to the bot is a command the extension answers, or the words of one of its keyboard buttons. */
export function isBotCommandText(text: string): boolean {
  return commandIn(text) !== undefined;
}

/**
 * A command to the bot that the extension answers (see BotCommand), from a line of the Telegram session's transcript:
 * the line that queues it while Claude is busy, or the one that hands it to Claude (one message can have both).
 * Undefined for anything else, tool results and the message's words quoted elsewhere included.
 */
export function parseBotCommand(line: string): BotCommand | undefined {
  if (!line.includes('plugin:telegram:telegram')) return undefined;
  let o: { type?: string; operation?: string; content?: unknown; isSidechain?: boolean; timestamp?: string; message?: { content?: unknown } };
  try {
    o = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!o || typeof o !== 'object' || o.isSidechain) return undefined;
  let content: unknown;
  if (o.type === 'queue-operation' && o.operation === 'enqueue') content = o.content;
  else if (o.type === 'user') {
    const c = o.message?.content;
    const only = Array.isArray(c) && c.length === 1 ? (c[0] as { type?: string; text?: unknown }) : undefined;
    content = typeof c === 'string' ? c : only?.type === 'text' ? only.text : undefined;
  }
  if (typeof content !== 'string') return undefined;
  const m = CHANNEL_WHOLE.exec(content.trim());
  const cmd = m ? commandIn(m[2]) : undefined;
  if (!m || !cmd) return undefined;
  const attrs: Record<string, string> = {};
  for (const a of m[1].matchAll(/(\w+)="([^"]*)"/g)) attrs[a[1]] = a[2];
  const at = Date.parse(attrs.ts ?? '') || Date.parse(o.timestamp ?? '');
  if (!attrs.chat_id || !attrs.message_id || !attrs.user_id || Number.isNaN(at)) return undefined;
  return { ...cmd, chatId: attrs.chat_id, messageId: attrs.message_id, userId: attrs.user_id, at };
}

/**
 * The accounts /switch names: its number in the list (from 1), else the accounts whose name is it, else those whose
 * name starts with it, else those whose name has it. Case does not matter. Several: the name was not clear enough.
 */
export function accountsNamed<T extends { label: string }>(accounts: readonly T[], arg: string): T[] {
  const q = arg.trim().toLowerCase();
  if (!q) return [];
  if (/^\d+$/.test(q)) {
    const a = accounts[Number(q) - 1];
    return a ? [a] : [];
  }
  const tests = [(n: string) => n === q, (n: string) => n.startsWith(q), (n: string) => n.includes(q)];
  for (const test of tests) {
    const hit = accounts.filter((a) => test(a.label.trim().toLowerCase()));
    if (hit.length) return hit;
  }
  return [];
}

// ------------------------------------------------------------------ Bot API

export interface TgUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

export interface TgUpdate {
  update_id: number;
  message?: { message_id: number; chat: { id: number; type: string }; from?: TgUser; text?: string };
}

export class TelegramError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

/**
 * Calls a Bot API method. Errors never carry the token: it is part of the address. allowed_updates is never sent:
 * Telegram keeps it for later calls, and the plugin needs button presses (callback_query) as well as messages.
 */
async function call<T>(token: string, method: string, params: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new TelegramError(`Could not reach Telegram (${String((e as Error).message).split(token).join('…')})`);
  }
  const body = (await res.json().catch(() => undefined)) as { ok?: boolean; result?: T; description?: string; error_code?: number } | undefined;
  if (!body?.ok) throw new TelegramError(body?.description ?? `Telegram answered ${res.status}`, body?.error_code ?? res.status);
  return body.result as T;
}

export const getMe = (token: string, signal?: AbortSignal) => call<TgUser>(token, 'getMe', {}, signal);

/** Messages sent to the bot from offset on, waiting up to timeoutS for one. 409: another process reads them. */
export const getUpdates = (token: string, offset: number, timeoutS: number, signal?: AbortSignal) =>
  call<TgUpdate[]>(token, 'getUpdates', { offset, timeout: timeoutS }, signal);

export const sendMessage = (token: string, chatId: number | string, text: string, signal?: AbortSignal) =>
  call<unknown>(token, 'sendMessage', { chat_id: chatId, text }, signal);

/** A message with buttons under the message box, which stay until other buttons replace them. */
export const sendWithKeyboard = (token: string, chatId: number | string, text: string, keyboard: ReplyKeyboard) =>
  call<unknown>(token, 'sendMessage', { chat_id: chatId, text, reply_markup: keyboard });

/** A button under one message. Pressing it hands data to the plugin, which passes VS Code's (vsc:…) on to VS Code. */
export interface InlineButton {
  text: string;
  callback_data: string;
  /** Its colour: green, blue or red. Without one, the app's own, which can be hard to see on a chat's background. */
  style?: 'success' | 'primary' | 'danger';
}

/** A message in Telegram's HTML (<b>, <i>, <pre>), with buttons under it. */
export const sendHtml = (token: string, chatId: number | string, html: string, buttons: InlineButton[][] = []) =>
  call<{ message_id: number }>(token, 'sendMessage', {
    chat_id: chatId,
    text: html,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    ...(buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {}),
  });

/** Puts new text and buttons on a message sendHtml sent. No buttons takes them away. */
export const editHtml = (token: string, chatId: number | string, messageId: number, html: string, buttons: InlineButton[][] = []) =>
  call<unknown>(token, 'editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text: html,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: buttons },
  });

/**
 * A rich message (Bot API 10.3): blocks in Telegram's rich HTML (<h4>, <p>, <pre>, <ul>…), and buttons in it, in rows
 * of their own that can sit on the left (<tg-button-row align="left">), where buttons under a message are centred.
 */
export const sendRich = (token: string, chatId: number | string, html: string) =>
  call<{ message_id: number }>(token, 'sendRichMessage', { chat_id: chatId, rich_message: { html, skip_entity_detection: true } });

/** Puts new content on a message sendRich sent: its buttons are part of it. */
export const editRich = (token: string, chatId: number | string, messageId: number, html: string) =>
  call<unknown>(token, 'editMessageText', { chat_id: chatId, message_id: messageId, rich_message: { html, skip_entity_detection: true } });

/** The bot's command menu in one chat. A chat's own menu comes before the one the plugin sets for all private chats. */
export const setChatCommands = (token: string, chatId: number | string, commands: ReadonlyArray<{ command: string; description: string }>) =>
  call<boolean>(token, 'setMyCommands', { commands, scope: { type: 'chat', chat_id: chatId } });

/** Shows "typing…" in a chat for up to 5 seconds, or until the bot sends a message there. */
export const sendTyping = (token: string, chatId: number | string, signal?: AbortSignal) =>
  call<boolean>(token, 'sendChatAction', { chat_id: chatId, action: 'typing' }, signal);

/** A bot token with its secret hidden but for a few characters at each end: "7012345678:AAH••••••••Qx4". */
export function maskToken(token: string): string {
  const i = token.indexOf(':');
  if (i < 0) return '••••••••';
  const secret = token.slice(i + 1);
  return `${token.slice(0, i)}:${secret.slice(0, 3)}••••••••${secret.length > 9 ? secret.slice(-3) : ''}`;
}

/** "Hiếu (@phamhieu)" */
export function personName(u: TgUser): string {
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ').trim() || 'Someone';
  return u.username ? `${name} (@${u.username})` : name;
}
