import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { IDLE_AFTER_MS, readTail } from './busy';
import { findClaude } from './claudePath';
import {
  allowedIds,
  allowedSenders,
  allowSender,
  anyoneAllowed,
  BOT_TOKEN_VAR,
  bunInstallCommand,
  claudeHome,
  disallowSender,
  findBunDir,
  findSavedBotToken,
  forgetFailedStart,
  forgetSavedBotToken,
  getMe,
  getUpdates,
  isPlausibleBotToken,
  livePoller,
  maskToken,
  pairingCode,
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
  TelegramWarn,
  telegramWarn,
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
/** Names of the people allowed, learnt when they were allowed: access.json keeps only their ids. Shared by every window. */
const PEOPLE_KEY = 'claudeAccounts.telegram.people';
const TERMINAL_NAME = 'Claude · Telegram';
/** How long set-up waits for a message to the bot. */
const PAIR_TIMEOUT_MS = 10 * 60_000;
/** A session marked to come back (a window reload for a switch) comes back if the window is up again within this. */
const REOPEN_WITHIN_MS = 2 * 60_000;
/** How long a closed terminal may take to go. */
const CLOSE_WAIT_MS = 5_000;
const PLUGIN_INSTALL_TIMEOUT_MS = 3 * 60_000;
/** Telegram shows "typing…" for 5 seconds: it is sent again within that while Claude works on a message. */
const TYPING_EVERY_MS = 4_000;
/** How long the view says "Replied just now" after Claude finished a message from Telegram. */
const REPLIED_FOR_MS = 60_000;
/**
 * After a start, the Accounts view is drawn again at these times: a claude that fails to start ends within seconds, and
 * VS Code tells nothing when the program in a terminal ends while the terminal stays open.
 */
const START_CHECKS_MS = [5_000, 15_000];
const BAD_TOKEN = 'That isn’t a bot token. It looks like 123456789:AAH… with no spaces.';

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

/** Someone allowed to message the bot, as they were when they were allowed. */
interface Person {
  name: string;
  username?: string;
  addedAt: number;
}

/** What the Accounts view shows about Telegram. */
export interface TelegramView {
  bot?: string;
  botName?: string;
  state: 'off' | 'ready' | 'running';
  warn?: TelegramWarn;
  /** While the session runs: Claude works on a message from Telegram, or finished one a moment ago. */
  activity?: 'working' | 'replied';
  /** The session's terminal is open: running, or stopped and showing why. */
  terminal?: boolean;
  /** Who may message the bot. */
  people?: { id: string; name: string; username?: string; addedAt?: number }[];
  /** The bot token, all but a few characters hidden. */
  token?: string;
  /** Set-up under way: it takes the place of the view. */
  setup?: TelegramSetupView;
}

/** A step of set-up, as the Accounts view draws it. */
export interface TelegramSetupView {
  stage: 'token' | 'checking' | 'waiting' | 'confirm' | 'done';
  /** Allowing one more person to message a bot already connected: there is no token step. */
  more?: boolean;
  /** checking: installing the plugin, or asking Telegram which bot the token belongs to. */
  checking?: 'plugin' | 'token';
  /** token: the plugin's folder holds a token already, which can be used. */
  saved?: boolean;
  error?: string;
  bot?: { username: string; name?: string };
  /** waiting: no message came in time. */
  expired?: boolean;
  /** confirm: who messaged the bot, what they sent, and the code the bot sent back to them. */
  person?: { id: string; name: string; username?: string; text?: string; at: number };
  code?: string;
  /** done: who was allowed, by name. */
  allowed?: string[];
}

/** What the Telegram parts of the Accounts view ask for. */
export type TelegramAction =
  | 'setup'
  | 'token'
  | 'useSaved'
  | 'cancel'
  | 'back'
  | 'wait'
  | 'allow'
  | 'notMe'
  | 'done'
  | 'addPerson'
  | 'removePerson'
  | 'toggle'
  | 'show'
  | 'openBot'
  | 'copyLink'
  | 'botFather'
  | 'remove';

export const TELEGRAM_ACTIONS: ReadonlySet<string> = new Set<TelegramAction>([
  'setup',
  'token',
  'useSaved',
  'cancel',
  'back',
  'wait',
  'allow',
  'notMe',
  'done',
  'addPerson',
  'removePerson',
  'toggle',
  'show',
  'openBot',
  'copyLink',
  'botFather',
  'remove',
]);

/** What the Telegram session needs from the rest of the extension. */
export interface TelegramHost {
  readonly log: vscode.LogOutputChannel;
  /** Draws the Accounts view and the status bar again. */
  render(): void;
  /** Brings the Accounts view into sight, for set-up started from elsewhere. */
  reveal(): void;
  /** Claude Code's transcripts folder. */
  projectsDir(): string;
  /** Gives VS Code's terminals the token in use now (see Controller.syncTerminal). */
  syncTerminal(): void;
  /** The name of the account new sessions use, if it is one from the list. */
  accountLabel(): string | undefined;
  /** The extension's storage folder: claude runs there when it installs the plugin. */
  readonly storageDir: string;
}

/** Set-up under way: what the view shows, and what only the extension keeps. */
interface Setup {
  view: TelegramSetupView;
  /** The bot's token, once Telegram took it. */
  token?: string;
  /** Stops waiting for a message. */
  abort?: AbortController;
  /** Who messaged the bot, while confirm asks about them. */
  sender?: Sender;
  /** The session ran before set-up stopped it: it starts again, in the same chat, when set-up ends. */
  resume?: boolean;
}

interface Sender {
  user: TgUser;
  chatId: number;
  text?: string;
}

/**
 * Claude Code's telegram plugin (Channels), run for the user: one claude session in a VS Code terminal, started with
 * --channels and the bot token in its own environment only. The token is kept in SecretStorage and never in the
 * plugin's .env, which every Claude session (each tab in VS Code) reads: they would all start the bot, and on Windows
 * the plugin cannot stop the others, so they would take each other's messages. After a switch of accounts the session
 * starts again on the new one, in the same chat. Connecting a bot and allowing people happen in the Accounts view.
 */
export class TelegramChannel implements vscode.Disposable {
  private terminal?: vscode.Terminal;
  private bot?: Omit<Bot, 'token'> & { hint: string };
  /** Telegram turned the bot token down when this window last asked (getMe answered 401). */
  private rejected = false;
  /** Set while the session is closed on purpose to start again: its state stays. */
  private restarting = false;
  /** Shows "typing…" in Telegram while the session works on a message from there. */
  private typing?: Typing;
  private setup?: Setup;
  /** Counts what set-up started, so an answer that comes after the user moved on is dropped. */
  private setupRun = 0;
  /** The renders START_CHECKS_MS after a start. */
  private readonly checks = new Set<NodeJS.Timeout>();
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
    // Who may message the bot, and which process holds it, change the Telegram row: draw it again at once.
    const files = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(telegramStateDir()), '{access.json,bot.pid}'));
    const redraw = () => this.host.render();
    this.disposables.push(files, files.onDidCreate(redraw), files.onDidChange(redraw), files.onDidDelete(redraw));
  }

  dispose(): void {
    this.typing?.dispose();
    this.setup?.abort?.abort();
    for (const t of this.checks) clearTimeout(t);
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
    const setup = this.setup?.view;
    if (!this.bot) return { state: 'off', setup };
    const running = !!this.alive();
    const dir = telegramStateDir();
    const access = readAccess(dir);
    const known = this.people();
    return {
      bot: this.bot.username,
      botName: this.bot.name,
      state: running ? 'running' : 'ready',
      warn: telegramWarn({
        rejected: this.rejected,
        running,
        failed: !!this.terminal?.exitStatus,
        allowed: anyoneAllowed(access),
        otherPid: running ? undefined : livePoller(dir),
      }),
      activity: running ? this.typing?.activity() : undefined,
      terminal: !!this.terminal,
      people: allowedIds(access).map((id) => ({ id, name: known[id]?.name ?? `ID ${id}`, username: known[id]?.username, addedAt: known[id]?.addedAt })),
      token: this.bot.hint,
      setup,
    };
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

  // ---------------------------------------------------------------- the Accounts view

  /** Runs what the Telegram parts of the Accounts view ask for. token: for 'token'; id: whom removePerson removes. */
  async act(action: TelegramAction, arg: { token?: string; id?: string } = {}): Promise<void> {
    switch (action) {
      case 'setup':
      case 'back':
        return this.connect();
      case 'token':
        return this.checkToken(arg.token ?? '');
      case 'useSaved': {
        const saved = findSavedBotToken(telegramStateDir());
        return saved ? this.checkToken(saved.token) : undefined;
      }
      case 'wait':
        return this.waitForPerson();
      case 'allow':
        return this.allowPerson();
      case 'notMe':
        if (this.setup) this.setup.sender = undefined;
        return this.waitForPerson();
      case 'cancel':
        return this.endSetup(false);
      case 'done':
        return this.endSetup(true);
      case 'addPerson':
        return this.allowSomeone();
      case 'removePerson':
        return arg.id ? this.removePerson(arg.id) : undefined;
      case 'toggle':
        return this.alive() ? this.stop() : this.start();
      case 'show':
        return this.terminal?.show();
      case 'openBot': {
        const bot = this.setup?.view.bot?.username ?? this.bot?.username;
        if (bot) await vscode.env.openExternal(vscode.Uri.parse(`https://t.me/${bot}`));
        return;
      }
      case 'copyLink': {
        const bot = this.setup?.view.bot?.username ?? this.bot?.username;
        if (bot) await vscode.env.clipboard.writeText(`https://t.me/${bot}`);
        return;
      }
      case 'botFather':
        await vscode.env.openExternal(vscode.Uri.parse('https://t.me/BotFather'));
        return;
      case 'remove':
        return this.disconnect(false);
    }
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
        const failed = this.terminal?.exitStatus ? this.terminal : undefined;
        if (failed) items.push({ label: '$(terminal) Show Why the Session Stopped', run: async () => failed.show() });
        items.push({
          label: '$(play) Start a Claude Session',
          description: failed ? 'Closes the one that stopped' : `@${bot.username} answers while it runs`,
          run: () => this.start(),
        });
      }
      items.push({ label: '$(link-external) Open the Bot in Telegram', description: `t.me/${bot.username}`, run: () => this.act('openBot') });
      const someone = anyoneAllowed(readAccess(telegramStateDir())) ? 'Allow Someone Else…' : 'Allow Someone…';
      items.push({ label: `$(person-add) ${someone}`, run: () => this.allowSomeone() });
      items.push({ label: '$(key) Use Another Bot Token…', run: () => this.connect() });
      items.push({ label: '$(debug-disconnect) Disconnect the Bot', run: () => this.disconnect() });
    }
    const pick = await vscode.window.showQuickPick(items, { placeHolder: bot ? `Telegram · @${bot.username}` : 'Telegram' });
    await pick?.run();
  }

  /** Opens set-up in the Accounts view, at the step that takes a bot token. */
  async connect(): Promise<void> {
    this.stopSetupWork();
    const resume = this.setup?.resume;
    this.setup = { view: { stage: 'token', saved: !!findSavedBotToken(telegramStateDir()) }, resume };
    this.host.reveal();
    this.host.render();
  }

  /**
   * Lets one more Telegram user message the bot: set-up in the Accounts view, at the step that waits for their message.
   * The session stops meanwhile, since one process at a time reads the bot's messages, and starts again afterwards.
   */
  async allowSomeone(): Promise<void> {
    const bot = await this.readBot();
    if (!bot) return this.connect();
    this.stopSetupWork();
    const resume = (this.setup?.resume ?? false) || (await this.pause());
    this.setup = { view: { stage: 'waiting', more: true, bot: { username: bot.username, name: bot.name } }, token: bot.token, resume };
    this.host.reveal();
    this.host.render();
    await this.waitForPerson();
  }

  /** Forgets the bot. confirm: ask first, in a dialog (the Accounts view asks in place). */
  async disconnect(confirm = true): Promise<void> {
    const bot = this.bot;
    if (!bot) return;
    if (confirm) {
      const ok = await vscode.window.showWarningMessage(
        `Disconnect @${bot.username}?`,
        { modal: true, detail: 'The Telegram session stops, and VS Code forgets the bot token. Who may message the bot stays in the plugin’s access.json.' },
        'Disconnect',
      );
      if (!ok) return;
    }
    this.stopSetupWork();
    this.setup = undefined;
    await this.stop();
    await this.ctx.secrets.delete(SECRET_KEY);
    this.bot = undefined;
    this.rejected = false;
    this.host.log.info(`Disconnected the Telegram bot @${bot.username}.`);
    this.host.render();
  }

  /**
   * Shows the session's terminal, or starts the session (connecting a bot first if there is none). A session that
   * stopped with an error is only shown: its terminal says why, and starting again blindly would likely fail the same
   * way. It starts again from the menu or the switch, or once its terminal is closed.
   */
  async open(): Promise<void> {
    if (!this.bot) return this.connect();
    if (this.terminal?.exitStatus) return this.terminal.show();
    await this.start();
  }

  async stop(): Promise<void> {
    if (!this.terminal) return;
    await this.close();
    await this.ctx.workspaceState.update(SESSION_KEY, undefined);
    this.host.log.info('Stopped the Telegram session.');
    this.host.render();
  }

  // ---------------------------------------------------------------- set-up

  /** Checks a token with Telegram (installing the plugin first if it is missing), keeps it, then has someone allowed. */
  private async checkToken(raw: string): Promise<void> {
    const st = this.setup;
    if (!st || st.view.stage !== 'token') return;
    const token = raw.trim();
    if (!isPlausibleBotToken(token)) return this.show(st, { ...st.view, error: BAD_TOKEN });
    const run = ++this.setupRun;
    const current = () => run === this.setupRun && this.setup === st;
    const saved = st.view.saved;
    try {
      if (!pluginInstalled(claudeHome())) {
        this.show(st, { stage: 'checking', checking: 'plugin' });
        await this.ensurePlugin();
        if (!current()) return;
      }
      this.show(st, { stage: 'checking', checking: 'token' });
      const me = await getMe(token);
      if (!current()) return;
      if (!me.username) throw new Error('Telegram gave no username for this bot.');
      // A session running on the bot before starts again on this one, in the same chat, when set-up ends.
      st.resume = (st.resume ?? false) || (await this.pause());
      await this.saveBot({ token, username: me.username, name: me.first_name });
      const dir = telegramStateDir();
      const moved = forgetSavedBotToken(dir);
      if (moved.length) {
        this.host.log.info(`Took the bot token out of ${moved.join(', ')}: only the Telegram session started from VS Code runs the bot now.`);
      }
      this.host.log.info(`Connected the Telegram bot @${me.username}.`);
      st.token = token;
      const bot = { username: me.username, name: me.first_name };
      const access = readAccess(dir);
      if (anyoneAllowed(access)) {
        const known = this.people();
        return this.show(st, { stage: 'done', bot, allowed: allowedIds(access).map((id) => known[id]?.name ?? `ID ${id}`) });
      }
      this.show(st, { stage: 'waiting', bot });
      await this.waitForPerson();
    } catch (e) {
      if (!current()) return;
      const why = e instanceof TelegramError && e.code === 401 ? 'Telegram did not accept this token. Copy it again from @BotFather.' : (e as Error).message;
      this.show(st, { stage: 'token', saved, error: why });
    }
  }

  /**
   * Waits for a direct message to the bot. Its sender gets a pairing code from the bot, and the view shows them with the
   * same code, to be allowed or not.
   */
  private async waitForPerson(): Promise<void> {
    const st = this.setup;
    const bot = st?.view.bot;
    if (!st?.token || !bot || (st.view.stage !== 'waiting' && st.view.stage !== 'confirm')) return;
    this.stopSetupWork();
    const run = this.setupRun;
    const current = () => run === this.setupRun && this.setup === st;
    const base = { stage: 'waiting' as const, more: st.view.more, bot };
    const other = livePoller(telegramStateDir());
    if (other !== undefined) {
      return this.show(st, { ...base, error: `Another Claude session runs @${bot.username} (process ${other}), maybe in another window. Stop it, then try again.` });
    }
    this.show(st, base);
    const abort = new AbortController();
    st.abort = abort;
    try {
      const sender = await waitForSender(st.token, abort.signal);
      if (!current()) return;
      if (!sender) return this.show(st, { ...base, expired: true });
      const code = pairingCode();
      await sendMessage(st.token, sender.chatId, `Pairing code: ${code}\n\nCheck that VS Code shows the same code, then choose Allow there.`).catch((e) =>
        this.host.log.warn(`Telegram: could not send the pairing code: ${(e as Error).message}`),
      );
      if (!current()) return;
      st.sender = sender;
      const u = sender.user;
      this.show(st, { ...base, stage: 'confirm', code, person: { id: String(u.id), name: fullName(u), username: u.username, text: sender.text, at: Date.now() } });
    } catch (e) {
      if (abort.signal.aborted || !current()) return;
      const why =
        e instanceof TelegramError && e.code === 409
          ? 'Another program reads this bot’s messages, maybe a Claude session in another window. Stop it, then try again.'
          : (e as Error).message;
      this.show(st, { ...base, error: why });
    }
  }

  /** Allows whoever confirm shows: they are added to the plugin's allowlist, and everyone else is turned away. */
  private async allowPerson(): Promise<void> {
    const st = this.setup;
    const s = st?.sender;
    if (!st || !s || !st.token || st.view.stage !== 'confirm') return;
    const dir = telegramStateDir();
    writeAccess(dir, allowSender(readAccess(dir), String(s.user.id)));
    await this.ctx.globalState.update(PEOPLE_KEY, { ...this.people(), [String(s.user.id)]: { name: fullName(s.user), username: s.user.username, addedAt: Date.now() } });
    this.host.log.info(`Telegram: ${personName(s.user)} (${s.user.id}) may message @${st.view.bot?.username}.`);
    st.sender = undefined;
    this.show(st, { stage: 'done', more: st.view.more, bot: st.view.bot, allowed: [fullName(s.user)] });
    await sendMessage(st.token, s.chatId, 'Connected. While Claude Code’s Telegram session runs in VS Code, what you send here goes to it.').catch(() => undefined);
  }

  /** Ends set-up. done: it finished; a first connection then starts the session. A session it stopped starts again. */
  private async endSetup(done: boolean): Promise<void> {
    const st = this.setup;
    if (!st) return;
    this.stopSetupWork();
    this.setup = undefined;
    this.host.render();
    if (st.resume) await this.start({ resume: true });
    else if (done && !st.view.more && this.bot) await this.start();
  }

  /** Takes someone off the plugin's allowlist. The plugin reads access.json on every message: no restart is needed. */
  private async removePerson(id: string): Promise<void> {
    const dir = telegramStateDir();
    writeAccess(dir, disallowSender(readAccess(dir), id));
    this.host.log.info(`Telegram: ${this.people()[id]?.name ?? id} may no longer message the bot.`);
    this.host.render();
  }

  /** Stops what set-up waits for, so its answer is dropped. */
  private stopSetupWork(): void {
    this.setupRun++;
    this.setup?.abort?.abort();
  }

  private show(st: Setup, view: TelegramSetupView): void {
    if (this.setup !== st) return;
    st.view = view;
    this.host.render();
  }

  /** Stops the session for a while (set-up reads the bot's messages): whether it ran. Its state stays, to resume. */
  private async pause(): Promise<boolean> {
    if (!this.alive() || !this.session()) return false;
    await this.close();
    return true;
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
    for (const ms of START_CHECKS_MS) {
      const t = setTimeout(() => {
        this.checks.delete(t);
        this.host.render();
      }, ms);
      this.checks.add(t);
    }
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

  /** Reads the bot, then asks Telegram whether it still takes the token: one revoked in @BotFather shows as such. */
  private async load(): Promise<void> {
    const b = await this.readBot();
    this.bot = b ? { username: b.username, name: b.name, hint: maskToken(b.token) } : undefined;
    this.rejected = false;
    this.host.render();
    if (!b) return;
    try {
      await getMe(b.token);
    } catch (e) {
      // Only a token still in use: another may have been saved meanwhile.
      if (!(e instanceof TelegramError && e.code === 401) || this.bot?.hint !== maskToken(b.token)) return;
      this.rejected = true;
      this.host.log.warn(`Telegram no longer accepts the token of @${b.username}. Paste a new one from @BotFather.`);
      this.host.render();
    }
  }

  private async saveBot(b: Bot): Promise<void> {
    await this.ctx.secrets.store(SECRET_KEY, JSON.stringify(b));
    this.bot = { username: b.username, name: b.name, hint: maskToken(b.token) };
    this.rejected = false;
    this.host.render();
  }

  private people(): Record<string, Person> {
    return this.ctx.globalState.get<Record<string, Person>>(PEOPLE_KEY) ?? {};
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
 * when it changed; costs no tokens. Also tells the Accounts view whether Claude works on a message from Telegram.
 */
class Typing implements vscode.Disposable {
  private readonly timer: NodeJS.Timeout;
  private file?: string;
  private seen?: { mtimeMs: number; size: number; chat?: string };
  private busy = false;
  private failing = false;
  /** Claude worked on a message from Telegram at the last check. */
  private working = false;
  private repliedAt = 0;
  /** Draws the view again once "Replied just now" is old. */
  private repliedTimer?: NodeJS.Timeout;

  constructor(
    private readonly sessionId: string,
    private readonly token: string,
    private readonly host: TelegramHost,
  ) {
    this.timer = setInterval(() => void this.tick(), TYPING_EVERY_MS);
  }

  dispose(): void {
    clearInterval(this.timer);
    clearTimeout(this.repliedTimer);
  }

  activity(): 'working' | 'replied' | undefined {
    if (this.working) return 'working';
    return Date.now() - this.repliedAt < REPLIED_FOR_MS ? 'replied' : undefined;
  }

  private setWorking(working: boolean): void {
    if (working === this.working) return;
    this.working = working;
    if (!working) {
      this.repliedAt = Date.now();
      clearTimeout(this.repliedTimer);
      this.repliedTimer = setTimeout(() => this.host.render(), REPLIED_FOR_MS + 100);
    }
    this.host.render();
  }

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      this.file ??= transcriptFile(this.host.projectsDir(), this.sessionId);
      if (!this.file) return; // nothing said yet
      const st = await fs.promises.stat(this.file);
      // A transcript that stops mid-turn and stays quiet: claude was closed or crashed.
      if (Date.now() - st.mtimeMs > IDLE_AFTER_MS) {
        this.setWorking(false);
        return;
      }
      const s = this.seen;
      if (!s || s.mtimeMs !== st.mtimeMs || s.size !== st.size) {
        this.seen = { mtimeMs: st.mtimeMs, size: st.size, chat: typingChat(await readTail(this.file, st.size)) };
      }
      const chat = this.seen?.chat;
      this.setWorking(!!chat);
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

/** "An Lê": first and last name, without the username. */
function fullName(u: TgUser): string {
  return [u.first_name, u.last_name].filter(Boolean).join(' ').trim() || (u.username ? `@${u.username}` : `ID ${u.id}`);
}

/**
 * Waits up to PAIR_TIMEOUT_MS for a direct message from a person; it is then marked read, so no session gets it.
 * Undefined when none came in time. Throws when signal aborts, and when Telegram refuses (409: another program reads
 * the bot's messages).
 */
async function waitForSender(token: string, signal: AbortSignal): Promise<Sender | undefined> {
  const until = Date.now() + PAIR_TIMEOUT_MS;
  let offset = 0;
  while (!signal.aborted && Date.now() < until) {
    const updates = await getUpdates(token, offset, Math.min(25, Math.ceil((until - Date.now()) / 1000)), signal);
    for (const u of updates) {
      offset = u.update_id + 1;
      const m = u.message;
      if (m?.chat.type === 'private' && m.from && !m.from.is_bot) {
        await getUpdates(token, offset, 0).catch(() => undefined); // marks it read
        return { user: m.from, chatId: m.chat.id, text: m.text };
      }
    }
  }
  return undefined;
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
