import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { IDLE_AFTER_MS, readTail } from './busy';
import { findClaude } from './claudePath';
import {
  allowedSenders,
  allowSender,
  BOT_TOKEN_VAR,
  bunInstallCommand,
  claudeHome,
  findBunDir,
  findSavedBotToken,
  forgetFailedStart,
  forgetSavedBotToken,
  getMe,
  getUpdates,
  isPlausibleBotToken,
  livePoller,
  pathWith,
  personName,
  pluginInstalled,
  readAccess,
  sendMessage,
  sendTyping,
  sessionArgs,
  TELEGRAM_MARKETPLACE,
  TELEGRAM_PLUGIN,
  TelegramError,
  telegramStateDir,
  TgUser,
  transcriptExists,
  transcriptFile,
  typingChat,
  writeAccess,
} from './telegramSetup';
import { runClaude } from './usage';

/** The bot, kept in SecretStorage: shared by every window, and onDidChange tells them all. */
const SECRET_KEY = 'claudeAccounts.telegram.bot';
/** The session of this workspace (SessionState), so it comes back in the same chat after a restart. */
const SESSION_KEY = 'claudeAccounts.telegram.session';
const TERMINAL_NAME = 'Claude · Telegram';
/** How long Connect waits for the first message to the bot. */
const PAIR_TIMEOUT_MS = 5 * 60_000;
/** A session marked to come back (a window reload for a switch) comes back if the window is up again within this. */
const REOPEN_WITHIN_MS = 2 * 60_000;
/** How long a closed terminal may take to go. */
const CLOSE_WAIT_MS = 5_000;
const PLUGIN_INSTALL_TIMEOUT_MS = 3 * 60_000;
/** Telegram shows "typing…" for 5 seconds: it is sent again within that while Claude works on a message. */
const TYPING_EVERY_MS = 4_000;

interface Bot {
  token: string;
  username: string;
  name?: string;
}

interface SessionState {
  /** The Claude session id the terminal runs: it resumes this chat when it starts again. */
  id: string;
  cwd: string;
  /** Set just before the window reloads for a switch: the session comes back on its own afterwards. */
  reopenAt?: number;
}

/** What the Accounts view shows about Telegram. */
export interface TelegramView {
  bot?: string;
  state: 'off' | 'ready' | 'running';
}

/** What the Telegram session needs from the rest of the extension. */
export interface TelegramHost {
  readonly log: vscode.LogOutputChannel;
  /** Draws the Accounts view and the status bar again. */
  render(): void;
  /** Claude Code's transcripts folder. */
  projectsDir(): string;
  /** Gives VS Code's terminals the token in use now (see Controller.syncTerminal). */
  syncTerminal(): void;
  /** The name of the account new sessions use, if it is one from the list. */
  accountLabel(): string | undefined;
  /** The extension's storage folder: claude runs there when it installs the plugin. */
  readonly storageDir: string;
}

/**
 * Claude Code's telegram plugin (Channels), run for the user: one claude session in a VS Code terminal, started with
 * --channels and the bot token in its own environment only. The token is kept in SecretStorage and never in the
 * plugin's .env, which every Claude session (each tab in VS Code) reads: they would all start the bot, and on Windows
 * the plugin cannot stop the others, so they would take each other's messages. After a switch of accounts the session
 * starts again on the new one, in the same chat.
 */
export class TelegramChannel implements vscode.Disposable {
  private terminal?: vscode.Terminal;
  private bot?: Omit<Bot, 'token'>;
  /** Set while the session is closed on purpose to start again: its state stays. */
  private restarting = false;
  /** Shows "typing…" in Telegram while the session works on a message from there. */
  private typing?: Typing;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly host: TelegramHost,
  ) {
    // After an extension host restart the session's terminal is still open: find it again.
    this.terminal = vscode.window.terminals.find(isOurs);
    this.disposables.push(
      vscode.window.onDidCloseTerminal((t) => {
        if (t !== this.terminal) return;
        this.terminal = undefined;
        this.typing?.dispose();
        this.typing = undefined;
        if (!this.restarting) {
          void this.ctx.workspaceState.update(SESSION_KEY, undefined);
          this.host.log.info('The Telegram session ended.');
        }
        this.host.render();
      }),
      ctx.secrets.onDidChange((e) => {
        if (e.key === SECRET_KEY) void this.load();
      }),
    );
  }

  dispose(): void {
    this.typing?.dispose();
    for (const d of this.disposables) d.dispose();
  }

  /** Reads the bot, and brings back a session a window reload for a switch closed. */
  async init(): Promise<void> {
    await this.load();
    const st = this.session();
    if (st?.reopenAt && Date.now() - st.reopenAt < REOPEN_WITHIN_MS && !this.terminal) {
      this.host.log.info('Starting the Telegram session again after the window reloaded.');
      await this.start({ resume: true }).catch((e) => this.host.log.error(`Telegram session: ${(e as Error).message}`));
    } else if (st?.reopenAt) {
      await this.saveSession({ ...st, reopenAt: undefined });
    }
    // A session still running from before an extension host restart.
    const bot = this.terminal && st && !this.typing ? await this.readBot() : undefined;
    if (bot && st && this.terminal) this.typing = new Typing(st.id, bot.token, this.host);
  }

  view(): TelegramView {
    return { bot: this.bot?.username, state: !this.bot ? 'off' : this.alive() ? 'running' : 'ready' };
  }

  /** The session's terminal, while claude runs in it. One that failed to start stays open, with the error, until closed. */
  private alive(): vscode.Terminal | undefined {
    return this.terminal && !this.terminal.exitStatus ? this.terminal : undefined;
  }

  /** Closes the terminal of a claude that ended, so a new session can start. */
  private dropEnded(): void {
    if (!this.terminal?.exitStatus) return;
    this.terminal.dispose();
    this.terminal = undefined;
  }

  // ---------------------------------------------------------------- commands

  /** The Telegram actions that fit now, in a quick pick. */
  async menu(): Promise<void> {
    const bot = this.bot;
    type Item = vscode.QuickPickItem & { run: () => Promise<unknown> };
    const items: Item[] = [];
    if (!bot) {
      items.push({ label: '$(plug) Connect a Bot…', detail: 'Chat with Claude Code from Telegram, and approve what it does from your phone.', run: () => this.connect() });
    } else {
      if (this.alive()) {
        items.push({ label: '$(terminal) Show the Session', run: async () => this.terminal?.show() });
        items.push({ label: '$(debug-stop) Stop the Session', description: 'The bot stops answering', run: () => this.stop() });
      } else {
        items.push({ label: '$(play) Start a Claude Session', description: `@${bot.username} answers while it runs`, run: () => this.start() });
      }
      items.push({ label: '$(link-external) Open the Bot in Telegram', description: `t.me/${bot.username}`, run: () => this.openBot() });
      items.push({ label: '$(person-add) Allow Someone Else…', run: () => this.allowSomeone() });
      items.push({ label: '$(debug-disconnect) Disconnect the Bot', run: () => this.disconnect() });
    }
    const pick = await vscode.window.showQuickPick(items, { placeHolder: bot ? `Telegram · @${bot.username}` : 'Telegram' });
    await pick?.run();
  }

  /**
   * Connect: the plugin installed, a bot token (one saved before, or pasted), and someone allowed to message the bot.
   * The token moves out of the plugin's folder into SecretStorage.
   */
  async connect(): Promise<void> {
    await this.ensurePlugin();
    const dir = telegramStateDir();
    const saved = findSavedBotToken(dir);
    let token: string | undefined;
    if (saved) {
      const use = await vscode.window.showQuickPick(
        [
          { label: 'Use the bot token found in the plugin’s folder', description: path.basename(saved.file), use: true },
          { label: 'Paste another token', use: false },
        ],
        { placeHolder: 'A bot token is already saved for the Telegram plugin' },
      );
      if (!use) return;
      if (use.use) token = saved.token;
    }
    token ??= await askBotToken();
    if (!token) return;

    let me: TgUser;
    try {
      me = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Checking the bot token…' }, () => getMe(token));
    } catch (e) {
      throw new Error(e instanceof TelegramError && e.code === 401 ? 'Telegram did not accept this bot token.' : (e as Error).message);
    }
    if (!me.username) throw new Error('Telegram gave no username for this bot.');
    // A session running on the bot before starts again on this one, in the same chat.
    const running = this.alive() ? this.session() : undefined;
    if (running) await this.close();
    let paired: boolean;
    try {
      await this.saveBot({ token, username: me.username, name: me.first_name });
      const moved = forgetSavedBotToken(dir);
      if (moved.length) {
        this.host.log.info(`Took the bot token out of ${moved.join(', ')}: only the Telegram session started from VS Code runs the bot now.`);
      }
      this.host.log.info(`Connected the Telegram bot @${me.username}.`);
      paired = allowedSenders(readAccess(dir)).length > 0 || (await this.pair({ token, username: me.username }));
    } finally {
      if (running) await this.start({ resume: true });
    }
    if (!paired) {
      void vscode.window.showWarningMessage(`@${me.username} is connected, but nobody may message it yet. Use Telegram › Allow Someone Else when you are ready.`);
      return;
    }
    if (running) return;
    const pick = await vscode.window.showInformationMessage(
      `@${me.username} is connected. Start a Claude session it talks to?`,
      'Start Session',
    );
    if (pick) await this.start();
  }

  /** Lets one more Telegram user message the bot. The session stops meanwhile: one process at a time reads messages. */
  async allowSomeone(): Promise<void> {
    const bot = await this.readBot();
    if (!bot) return this.connect();
    const st = this.alive() ? this.session() : undefined;
    if (st) await this.close();
    try {
      await this.pair(bot);
    } finally {
      if (st) await this.start({ resume: true });
    }
  }

  async disconnect(): Promise<void> {
    const bot = this.bot;
    if (!bot) return;
    const ok = await vscode.window.showWarningMessage(
      `Disconnect @${bot.username}?`,
      { modal: true, detail: 'The Telegram session stops, and VS Code forgets the bot token. Who may message the bot stays in the plugin’s access.json.' },
      'Disconnect',
    );
    if (!ok) return;
    await this.stop();
    await this.ctx.secrets.delete(SECRET_KEY);
    this.bot = undefined;
    this.host.log.info(`Disconnected the Telegram bot @${bot.username}.`);
    this.host.render();
  }

  async openBot(): Promise<void> {
    if (this.bot) await vscode.env.openExternal(vscode.Uri.parse(`https://t.me/${this.bot.username}`));
  }

  /** Shows the session's terminal, or starts the session (connecting a bot first if there is none). */
  async open(): Promise<void> {
    if (!this.bot) return this.connect();
    await this.start();
  }

  async stop(): Promise<void> {
    if (!this.terminal) return;
    await this.close();
    await this.ctx.workspaceState.update(SESSION_KEY, undefined);
    this.host.log.info('Stopped the Telegram session.');
    this.host.render();
  }

  // ---------------------------------------------------------------- after a switch

  /**
   * After a switch of accounts: the session still runs on the account it started with, so it starts again on the one in
   * use, in the same chat, and the people allowed hear about it on Telegram. limit: the old account ran out, which may
   * have stopped a step; Claude goes on with it only when asked.
   */
  async restartOnNewAccount(limit: boolean): Promise<void> {
    if (!this.alive()) return;
    await this.close();
    await this.start({ resume: true });
    if (!this.alive()) return;
    const who = this.host.accountLabel();
    this.host.log.info(`Restarted the Telegram session on ${who ? `"${who}"` : 'the account in use'}.`);
    await this.notify(
      `Claude Code switched to ${who ? `“${who}”` : 'another account'}.` +
        (limit ? ' The previous one ran out of usage: send “continue” to finish what was cut short.' : ' This chat goes on.'),
    );
  }

  /** The window is about to reload for a switch: the session goes with it, and comes back once the window is up. */
  async markReopen(): Promise<void> {
    const st = this.alive() ? this.session() : undefined;
    if (st) await this.saveSession({ ...st, reopenAt: Date.now() });
  }

  // ---------------------------------------------------------------- the session

  /**
   * Starts the session in a terminal: claude --channels, with the bot token and Bun's folder in its environment only.
   * resume: in the chat of the session before (same folder, same id), if it wrote one.
   */
  async start(opts: { resume?: boolean } = {}): Promise<void> {
    this.dropEnded();
    if (this.terminal) {
      this.terminal.show();
      return;
    }
    const bot = await this.readBot();
    if (!bot) return this.connect();
    await this.ensurePlugin();
    const bunDir = findBunDir();
    if (!bunDir) {
      const pick = await vscode.window.showWarningMessage('The Telegram plugin runs on Bun, which is not installed.', 'Install Bun');
      if (pick) installBun();
      return;
    }
    const claude = findClaude(process.env);
    if (!claude) throw new Error('Claude Code (claude) was not found on the PATH.');

    const dir = telegramStateDir();
    const other = livePoller(dir);
    if (other !== undefined) {
      const go = await vscode.window.showWarningMessage(
        `Another Claude session already runs @${bot.username} (process ${other}), maybe in another window.`,
        { modal: true, detail: 'Telegram gives each message to one of them only. Stop that one to have this session get every message.' },
        'Stop It and Start Here',
        'Start Anyway',
      );
      if (!go) return;
      if (go === 'Stop It and Start Here') await stopPoller(other, this.host.log);
    }

    const prev = opts.resume ? this.session() : undefined;
    const cwd = prev?.cwd ?? (await pickFolder());
    if (!cwd) return;
    const id = prev?.id ?? crypto.randomUUID();
    const resume = !!prev && transcriptExists(this.host.projectsDir(), id);
    this.host.syncTerminal(); // the token of the account in use, before the terminal takes its environment
    try {
      if (forgetFailedStart(claudeHome())) {
        this.host.log.info('Took the Telegram plugin off the servers Claude Code skips (other sessions failed to start it there), so this session runs it.');
      }
    } catch (e) {
      this.host.log.warn(`Could not clear the Telegram plugin from Claude Code's mcp-needs-auth-cache.json: ${(e as Error).message}`);
    }
    const p = pathWith(process.env, bunDir);
    const windowsScript = process.platform === 'win32' && /\.(cmd|bat)$/i.test(claude);
    const args = sessionArgs(id, resume);
    this.terminal = vscode.window.createTerminal({
      name: TERMINAL_NAME,
      iconPath: new vscode.ThemeIcon('comment-discussion'),
      cwd,
      // A claude.cmd install needs cmd to run it. Without a shell in between, the terminal closes when claude exits
      // normally (/exit), and stays to show the error when it fails.
      shellPath: windowsScript ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe') : claude,
      shellArgs: windowsScript ? ['/d', '/c', claude, ...args] : args,
      // Only this terminal gets the token. Other extensions can read a terminal's creation options; any program of the
      // user could read the plugin's .env just as well.
      env: { [BOT_TOKEN_VAR]: bot.token, [p.key]: p.value },
      // Not brought back by VS Code after a restart: it would come back as a shell, without claude.
      isTransient: true,
    });
    await this.saveSession({ id, cwd });
    this.typing?.dispose();
    this.typing = new Typing(id, bot.token, this.host);
    this.terminal.show();
    this.host.log.info(`Started the Telegram session for @${bot.username} in ${cwd}${resume ? ', in the same chat as before' : ''}.`);
    this.host.render();
  }

  /** Closes the session's terminal and waits until it is gone; its state stays, so it can start again in the same chat. */
  private async close(): Promise<void> {
    const t = this.terminal;
    if (!t) return;
    this.restarting = true;
    try {
      const gone = new Promise<void>((resolve) => {
        const sub = vscode.window.onDidCloseTerminal((c) => {
          if (c === t) {
            sub.dispose();
            resolve();
          }
        });
        setTimeout(() => {
          sub.dispose();
          resolve();
        }, CLOSE_WAIT_MS);
      });
      t.dispose();
      await gone;
      this.terminal = undefined;
      // The plugin's server should end with claude. If it is still there, it would keep the bot's messages.
      const left = livePoller(telegramStateDir());
      if (left !== undefined) await stopPoller(left, this.host.log);
    } finally {
      this.restarting = false;
    }
  }

  // ---------------------------------------------------------------- pairing

  /**
   * Waits for a direct message to the bot, then asks whether its sender may use it: they are added to the plugin's
   * allowlist, everyone else is turned away. Returns whether someone was allowed.
   */
  private async pair(bot: { token: string; username: string }): Promise<boolean> {
    const other = livePoller(telegramStateDir());
    if (other !== undefined) {
      throw new Error(`Another Claude session runs @${bot.username} (process ${other}). Stop it, then try again.`);
    }
    void vscode.window.showInformationMessage(`On Telegram, send any message to @${bot.username}.`, 'Open in Telegram').then((pick) => {
      if (pick) void vscode.env.openExternal(vscode.Uri.parse(`https://t.me/${bot.username}`));
    });
    const sender = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Waiting for a message to @${bot.username}…`, cancellable: true },
      (_, cancel) => waitForSender(bot.token, cancel),
    );
    if (!sender) {
      void vscode.window.showWarningMessage(`No message reached @${bot.username}.`);
      return false;
    }
    const ok = await vscode.window.showInformationMessage(
      `Let ${personName(sender.user)} use @${bot.username}?`,
      {
        modal: true,
        detail: 'They can then send Claude Code work to do on this computer, and allow the commands it asks to run. Everyone else is ignored.',
      },
      'Allow',
    );
    if (!ok) return false;
    const dir = telegramStateDir();
    writeAccess(dir, allowSender(readAccess(dir), String(sender.user.id)));
    this.host.log.info(`Telegram: ${personName(sender.user)} (${sender.user.id}) may message @${bot.username}.`);
    await sendMessage(bot.token, sender.chatId, `Connected. While Claude Code’s Telegram session runs in VS Code, what you send here goes to it.`).catch(
      () => undefined,
    );
    return true;
  }

  /** Tells everyone allowed, on Telegram. Failures are only logged. */
  private async notify(text: string): Promise<void> {
    const bot = await this.readBot();
    if (!bot) return;
    for (const id of allowedSenders(readAccess(telegramStateDir()))) {
      await sendMessage(bot.token, id, text).catch((e) => this.host.log.warn(`Telegram: could not message ${id}: ${(e as Error).message}`));
    }
  }

  // ---------------------------------------------------------------- the plugin

  /** Installs the telegram plugin into Claude Code (user scope) when it is not there. */
  private async ensurePlugin(): Promise<void> {
    if (pluginInstalled(claudeHome())) return;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Installing Claude Code’s Telegram plugin…' }, async () => {
      const install = () => runClaude(['plugin', 'install', TELEGRAM_PLUGIN, '--scope', 'user'], process.env, this.host.storageDir, PLUGIN_INSTALL_TIMEOUT_MS);
      let run = await install();
      if (run.code !== 0 && /marketplace/i.test(run.stdout + run.stderr) && /not found/i.test(run.stdout + run.stderr)) {
        this.host.log.info(`Adding the plugin marketplace ${TELEGRAM_MARKETPLACE}.`);
        await runClaude(['plugin', 'marketplace', 'add', TELEGRAM_MARKETPLACE], process.env, this.host.storageDir, PLUGIN_INSTALL_TIMEOUT_MS);
        run = await install();
      }
      if (run.code !== 0 || !pluginInstalled(claudeHome())) {
        const why = run.failure ?? (run.stderr || run.stdout).trim().split('\n').pop()?.trim() ?? `exit code ${run.code}`;
        throw new Error(`Could not install the Telegram plugin: ${why}`);
      }
      this.host.log.info(`Installed the Claude Code plugin ${TELEGRAM_PLUGIN}.`);
    });
  }

  // ---------------------------------------------------------------- storage

  private async readBot(): Promise<Bot | undefined> {
    try {
      const b = JSON.parse((await this.ctx.secrets.get(SECRET_KEY)) ?? 'null') as Bot | null;
      return b && typeof b.token === 'string' && typeof b.username === 'string' ? b : undefined;
    } catch {
      return undefined;
    }
  }

  private async load(): Promise<void> {
    const b = await this.readBot();
    this.bot = b ? { username: b.username, name: b.name } : undefined;
    this.host.render();
  }

  private async saveBot(b: Bot): Promise<void> {
    await this.ctx.secrets.store(SECRET_KEY, JSON.stringify(b));
    this.bot = { username: b.username, name: b.name };
    this.host.render();
  }

  private session(): SessionState | undefined {
    return this.ctx.workspaceState.get<SessionState>(SESSION_KEY);
  }

  private saveSession(s: SessionState): Thenable<void> {
    return this.ctx.workspaceState.update(SESSION_KEY, s);
  }
}

/**
 * Keeps "typing…" up in the Telegram chat whose message the session works on, until Claude answers there or its turn
 * ends: the plugin sends it once, and Telegram drops it after 5 seconds. Reads the session's transcript again only
 * when it changed; costs no tokens.
 */
class Typing implements vscode.Disposable {
  private readonly timer: NodeJS.Timeout;
  private file?: string;
  private seen?: { mtimeMs: number; size: number; chat?: string };
  private busy = false;
  private failing = false;

  constructor(
    private readonly sessionId: string,
    private readonly token: string,
    private readonly host: TelegramHost,
  ) {
    this.timer = setInterval(() => void this.tick(), TYPING_EVERY_MS);
  }

  dispose(): void {
    clearInterval(this.timer);
  }

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      this.file ??= transcriptFile(this.host.projectsDir(), this.sessionId);
      if (!this.file) return; // nothing said yet
      const st = await fs.promises.stat(this.file);
      // A transcript that stops mid-turn and stays quiet: claude was closed or crashed.
      if (Date.now() - st.mtimeMs > IDLE_AFTER_MS) return;
      const s = this.seen;
      if (!s || s.mtimeMs !== st.mtimeMs || s.size !== st.size) {
        this.seen = { mtimeMs: st.mtimeMs, size: st.size, chat: typingChat(await readTail(this.file, st.size)) };
      }
      const chat = this.seen?.chat;
      if (chat) await sendTyping(this.token, chat);
      this.failing = false;
    } catch (e) {
      if (!this.failing) this.host.log.warn(`Telegram: could not show "typing…": ${(e as Error).message}`);
      this.failing = true;
    } finally {
      this.busy = false;
    }
  }
}

function isOurs(t: vscode.Terminal): boolean {
  const o = t.creationOptions as vscode.TerminalOptions;
  return o?.name === TERMINAL_NAME || t.name === TERMINAL_NAME;
}

async function askBotToken(): Promise<string | undefined> {
  const raw = await vscode.window.showInputBox({
    title: 'Connect a Telegram Bot',
    prompt: 'In Telegram, send /newbot to @BotFather, choose a name, then paste the token it gives you',
    placeHolder: '123456789:AAH…',
    password: true,
    ignoreFocusOut: true,
    validateInput: (v) => (!v.trim() || isPlausibleBotToken(v.trim()) ? null : 'A bot token looks like 123456789:AAH…'),
  });
  const t = raw?.trim() ?? '';
  return isPlausibleBotToken(t) ? t : undefined;
}

/** Waits up to PAIR_TIMEOUT_MS for a direct message from a person; it is then marked read, so no session gets it. */
async function waitForSender(token: string, cancel: vscode.CancellationToken): Promise<{ user: TgUser; chatId: number } | undefined> {
  const abort = new AbortController();
  const sub = cancel.onCancellationRequested(() => abort.abort());
  const until = Date.now() + PAIR_TIMEOUT_MS;
  let offset = 0;
  try {
    while (!cancel.isCancellationRequested && Date.now() < until) {
      let updates;
      try {
        updates = await getUpdates(token, offset, Math.min(25, Math.ceil((until - Date.now()) / 1000)), abort.signal);
      } catch (e) {
        if (cancel.isCancellationRequested) return undefined;
        if (e instanceof TelegramError && e.code === 409) throw new Error('Another program reads this bot’s messages. Stop it, then try again.');
        throw e;
      }
      for (const u of updates) {
        offset = u.update_id + 1;
        const m = u.message;
        if (m?.chat.type === 'private' && m.from && !m.from.is_bot) {
          await getUpdates(token, offset, 0).catch(() => undefined); // marks it read
          return { user: m.from, chatId: m.chat.id };
        }
      }
    }
    return undefined;
  } finally {
    sub.dispose();
  }
}

/** The folder the session works in: the workspace folder, one picked when there are several, else the home folder. */
async function pickFolder(): Promise<string | undefined> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length <= 1) return folders[0]?.uri.fsPath ?? os.homedir();
  const pick = await vscode.window.showWorkspaceFolderPick({ placeHolder: 'The folder Claude works in for Telegram' });
  return pick?.uri.fsPath;
}

function installBun(): void {
  const t = vscode.window.createTerminal({ name: 'Install Bun' });
  t.show();
  t.sendText(bunInstallCommand());
}

/** Ends the plugin server that holds the bot (bot.pid), if it is a bun process; a recycled pid is left alone. */
async function stopPoller(pid: number, log: vscode.LogOutputChannel): Promise<void> {
  const name = await processName(pid);
  if (!/bun/i.test(name)) {
    log.info(`The Telegram plugin's bot.pid names process ${pid}, which is not bun (${name || 'unknown'}): left alone.`);
    return;
  }
  try {
    process.kill(pid);
    log.info(`Stopped the Telegram plugin server left running (process ${pid}).`);
  } catch (e) {
    log.warn(`Could not stop process ${pid}: ${(e as Error).message}`);
  }
}

function processName(pid: number): Promise<string> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      const tasklist = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe');
      execFile(tasklist, ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true }, (err, out) => {
        resolve(err ? '' : (/^"([^"]+)"/.exec(out.trim())?.[1] ?? ''));
      });
    } else {
      execFile('ps', ['-p', String(pid), '-o', 'comm='], (err, out) => resolve(err ? '' : out.trim()));
    }
  });
}
