import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { IDLE_AFTER_MS, readTail } from './busy';
import { findClaude, installedClaudeDir, setClaudeFallbackDir } from './claudePath';
import {
  allowedIds,
  allowedSenders,
  allowSender,
  anyoneAllowed,
  BOT_TOKEN_VAR,
  BOT_MENU,
  botId,
  botStateDir,
  bunInstallCommand,
  claudeHome,
  disallowSender,
  findBunDir,
  findSavedBotToken,
  forgetFailedStart,
  forgetSavedBotToken,
  getMe,
  getUpdates,
  INSTALL_CANCELLED,
  installerCommand,
  isPlausibleBotToken,
  livePoller,
  mainKeyboard,
  OWN_COMMANDS_VAR,
  parseBots,
  patchPlugin,
  patchPluginPrompts,
  PROMPTS_KEY_VAR,
  PROMPTS_VAR,
  ReplyKeyboard,
  pathWith,
  personName,
  pluginInstalled,
  readAccess,
  runInstaller,
  SavedBot,
  SavedBots,
  sendMessage,
  sendTyping,
  sendWithKeyboard,
  sessionArgs,
  setChatCommands,
  TELEGRAM_MARKETPLACE,
  TELEGRAM_NEEDS,
  TELEGRAM_PLUGIN,
  TelegramError,
  TelegramNeed,
  telegramStateDir,
  TelegramWarn,
  telegramWarn,
  TgUser,
  transcriptExists,
  transcriptFile,
  typingChat,
  withBot,
  withoutBot,
  writeAccess,
} from './telegramSetup';
import { hookSettings, PromptRelay } from './telegramPrompts';
import { runClaude } from './usage';

/** The saved bots (SavedBots), kept in SecretStorage: shared by every window, and onDidChange tells them all. */
const BOTS_KEY = 'claudeAccounts.telegram.bots';
/** The one bot the first Telegram release kept: moved into BOTS_KEY. */
const LEGACY_BOT_KEY = 'claudeAccounts.telegram.bot';
/** The bot saved first, which keeps the plugin's own state folder (botStateDir). Kept after it is removed. */
const FIRST_BOT_KEY = 'claudeAccounts.telegram.firstBot';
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
/** How long the installer of Claude Code or Bun may take. */
const INSTALL_TIMEOUT_MS = 5 * 60_000;
/** What the log and errors call each thing Telegram remote needs. */
const NEED_NAMES: Record<TelegramNeed, string> = { claude: 'Claude Code', bun: 'Bun', plugin: 'the Telegram plugin' };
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

interface SessionState {
  /** The Claude session id the terminal runs: it resumes this chat when it starts again. */
  id: string;
  cwd: string;
  /** Set just before the window reloads for a switch: the session comes back on its own afterwards. */
  reopenAt?: number;
  /** Where the session's hook calls VS Code with its prompts and questions, when it does (see telegramPrompts.ts). */
  prompts?: { port: number; key: string };
}

/** Someone allowed to message a bot, as they were when they were allowed. */
interface Person {
  name: string;
  username?: string;
  addedAt: number;
}

/** A saved bot, as the bot menu of the Accounts view shows it. */
export interface TelegramBotView {
  id: string;
  username: string;
  name?: string;
  /** The bot in use: the Telegram session runs on it. */
  active: boolean;
  /** Telegram turned its token down. */
  rejected: boolean;
  /** How many people may message it. */
  allowed: number;
}

/** What the Accounts view shows about Telegram. The bot fields are the bot in use's. */
export interface TelegramView {
  bot?: string;
  /** off: no bot in use. */
  state: 'off' | 'ready' | 'running';
  warn?: TelegramWarn;
  /** While the session runs: Claude works on a message from Telegram, or finished one a moment ago. */
  activity?: 'working' | 'replied';
  /** Every saved bot, the one in use first. */
  bots: TelegramBotView[];
  /** Getting this computer ready, from the row's switch: a box under the row. */
  prep?: TelegramPrepView;
  /** Set-up under way: a popup over the view. */
  setup?: TelegramSetupView;
}

/** Getting this computer ready for Telegram remote, before a bot is added. */
export interface TelegramPrepView {
  /** checking: looking for what is needed; needs: something is missing; installing; ready: all there, the bot token is next. */
  stage: 'checking' | 'needs' | 'installing' | 'ready';
  /** Each thing needed, in install order, and whether it is there. */
  needs: { what: TelegramNeed; ok: boolean }[];
  /** installing: what is being installed now. */
  installing?: TelegramNeed;
  /** needs: why the last install failed. */
  error?: string;
}

/** A step of set-up, as the popups of the Accounts view draw it. */
export interface TelegramSetupView {
  stage: 'token' | 'checking' | 'waiting' | 'confirm';
  /** Allowing one more person to message the bot in use: there is no token step. */
  more?: boolean;
  /** checking: installing the plugin, or asking Telegram which bot the token belongs to. */
  checking?: 'plugin' | 'token';
  /** token: the plugin's folder holds a token already, which can be used. */
  saved?: boolean;
  error?: string;
  bot?: { username: string; name?: string };
  /** waiting: no message came in time. */
  expired?: boolean;
  /** confirm: who messaged the bot, and what they sent. Allow lets them message it; Deny waits for another message. */
  person?: { id: string; name: string; username?: string; text?: string; at: number };
}

/** What the Telegram parts of the Accounts view ask for. */
export type TelegramAction =
  | 'setup'
  | 'token'
  | 'useSaved'
  | 'cancel'
  | 'wait'
  | 'allow'
  | 'notMe'
  | 'addPerson'
  | 'toggle'
  | 'show'
  | 'openBot'
  | 'botFather'
  | 'useBot'
  | 'removeBot'
  | 'prepare'
  | 'unprepare'
  | 'install';

export const TELEGRAM_ACTIONS: ReadonlySet<string> = new Set<TelegramAction>([
  'setup',
  'token',
  'useSaved',
  'cancel',
  'wait',
  'allow',
  'notMe',
  'addPerson',
  'toggle',
  'show',
  'openBot',
  'botFather',
  'useBot',
  'removeBot',
  'prepare',
  'unprepare',
  'install',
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
  /** The bot set-up is about, once Telegram took its token. */
  bot?: SavedBot;
  /** Stops waiting for a message. */
  abort?: AbortController;
  /** Who messaged the bot, while confirm asks whether they may. */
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
 * --channels and the token of the bot in use in its own environment only. Several bots can be saved; only the one in
 * use runs. Tokens are kept in SecretStorage and never in the plugin's .env, which every Claude session (each tab in
 * VS Code) reads: they would all start the bot, and on Windows the plugin cannot stop the others, so they would take
 * each other's messages. Each bot has its own state folder (botStateDir), so its own people allowed. After a switch of
 * accounts the session starts again on the new one, in the same chat. Connecting bots and allowing people happen in
 * the Accounts view.
 */
export class TelegramChannel implements vscode.Disposable {
  private terminal?: vscode.Terminal;
  private bots: SavedBots = { bots: [] };
  /** The bot the session runs on, while it runs. */
  private sessionBot?: string;
  /** Bots whose token Telegram turned down when this window last asked (getMe answered 401). */
  private readonly rejected = new Set<string>();
  /** The token each bot had when it was last checked with Telegram, so it is checked again only once changed. */
  private readonly checked = new Map<string, string>();
  /** Set while the session is closed on purpose to start again: its state stays. */
  private restarting = false;
  /** Shows "typing…" in Telegram while the session works on a message from there. */
  private typing?: Typing;
  private setup?: Setup;
  /** Getting this computer ready, from the Telegram row's switch, before a bot is added. */
  private prep?: TelegramPrepView;
  /** Stops the install under way: Cancel under the list of what is missing, or the switch turned off. */
  private installing?: AbortController;
  /** Counts what set-up started, so an answer that comes after the user moved on is dropped. */
  private setupRun = 0;
  /** The renders START_CHECKS_MS after a start. */
  private readonly checks = new Set<NodeJS.Timeout>();
  /** Watches the state folder of the bot in use. */
  private watcher?: vscode.Disposable;
  private watching?: string;
  /** Shows the session's permission prompts and questions on Telegram, and answers them from there. */
  private readonly prompts: PromptRelay;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly host: TelegramHost,
  ) {
    // After an extension host restart the session's terminal is still open: find it again.
    this.terminal = vscode.window.terminals.find(isOurs);
    this.prompts = new PromptRelay({
      target: () => {
        const bot = this.active();
        if (!bot || !this.terminal || this.sessionBot !== bot.id) return undefined;
        return { token: bot.token, chats: allowedSenders(readAccess(this.dir(bot.id))) };
      },
      press: (keys) => {
        if (!this.terminal) return false;
        this.terminal.sendText(keys, false);
        return true;
      },
      log: this.host.log,
    });
    this.disposables.push(
      vscode.window.onDidCloseTerminal((t) => {
        if (t !== this.terminal) return;
        this.terminal = undefined;
        this.sessionBot = undefined;
        this.typing?.dispose();
        this.typing = undefined;
        if (!this.restarting) {
          void this.ctx.workspaceState.update(SESSION_KEY, undefined);
          this.host.log.info('The Telegram session ended.');
        }
        this.host.render();
      }),
      ctx.secrets.onDidChange((e) => {
        if (e.key === BOTS_KEY) void this.load();
      }),
    );
  }

  dispose(): void {
    this.prompts.dispose();
    this.typing?.dispose();
    this.setup?.abort?.abort();
    this.watcher?.dispose();
    for (const t of this.checks) clearTimeout(t);
    for (const d of this.disposables) d.dispose();
  }

  /** Reads the bots, and brings back a session a window reload for a switch closed. */
  async init(): Promise<void> {
    await this.load();
    const st = this.session();
    if (st?.reopenAt && Date.now() - st.reopenAt < REOPEN_WITHIN_MS && !this.terminal) {
      this.host.log.info('Starting the Telegram session again after the window reloaded.');
      await this.start({ resume: true }).catch((e) => this.host.log.error(`Telegram session: ${(e as Error).message}`));
    } else if (st?.reopenAt) {
      await this.saveSession({ ...st, reopenAt: undefined });
    }
    // A session still running from before an extension host restart: it runs on the bot in use.
    const bot = this.active();
    if (this.terminal && st && bot && !this.typing) {
      this.sessionBot = bot.id;
      this.typing = new Typing(st.id, bot.token, this.host);
      // Its hook still calls the port and key it was started with.
      if (st.prompts) {
        const was = st.prompts;
        await this.prompts.listen(was).then(
          (at) => {
            if (at.port !== was.port) this.host.log.warn('The Telegram session cannot reach VS Code with its prompts until it starts again: they show only in its terminal.');
          },
          (e) => this.host.log.warn(`Could not take the Telegram session's prompts: ${(e as Error).message}`),
        );
      }
    }
  }

  view(): TelegramView {
    const setup = this.setup?.view;
    const bot = this.active();
    const bots = [...this.bots.bots]
      .sort((a, b) => Number(b.id === bot?.id) - Number(a.id === bot?.id))
      .map((b) => {
        const access = readAccess(this.dir(b.id));
        return {
          id: b.id,
          username: b.username,
          name: b.name,
          active: b.id === bot?.id,
          rejected: this.rejected.has(b.id),
          allowed: anyoneAllowed(access) ? allowedIds(access).length : 0,
        };
      });
    if (!bot) return { state: 'off', bots, setup, prep: this.prep };
    const running = !!this.alive();
    const dir = this.dir(bot.id);
    return {
      bot: bot.username,
      state: running ? 'running' : 'ready',
      warn: telegramWarn({
        rejected: this.rejected.has(bot.id),
        running,
        failed: !!this.terminal?.exitStatus,
        allowed: anyoneAllowed(readAccess(dir)),
        otherPid: running ? undefined : livePoller(dir),
      }),
      activity: running ? this.typing?.activity() : undefined,
      bots,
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
    this.sessionBot = undefined;
  }

  private active(): SavedBot | undefined {
    return this.bots.bots.find((b) => b.id === this.bots.active);
  }

  /** The bot's state folder: its access.json and bot.pid. */
  private dir(id: string): string {
    return botStateDir(id, this.ctx.globalState.get<string>(FIRST_BOT_KEY));
  }

  // ---------------------------------------------------------------- the Accounts view

  /**
   * Runs what the Telegram parts of the Accounts view ask for. token: for 'token'. id: the bot for useBot, removeBot and
   * openBot.
   */
  async act(action: TelegramAction, arg: { token?: string; id?: string } = {}): Promise<void> {
    switch (action) {
      case 'setup':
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
      case 'addPerson':
        return this.allowSomeone();
      case 'toggle':
        return this.alive() ? this.stop() : this.start();
      case 'show':
        return this.terminal?.show();
      case 'openBot': {
        const bot = this.username(arg.id);
        if (bot) await vscode.env.openExternal(vscode.Uri.parse(`https://t.me/${bot}`));
        return;
      }
      case 'botFather':
        await vscode.env.openExternal(vscode.Uri.parse('https://t.me/BotFather'));
        return;
      case 'useBot':
        return arg.id ? this.useBot(arg.id) : undefined;
      case 'removeBot':
        return arg.id ? this.removeBot(arg.id) : undefined;
      case 'prepare':
        return this.prepare();
      case 'unprepare':
        // Cancel, or the switch turned off: an install under way stops, and the box closes.
        if (this.installing) {
          this.host.log.info('Telegram set-up: install cancelled.');
          this.installing.abort();
          this.installing = undefined;
        }
        this.prep = undefined;
        return this.host.render();
      case 'install':
        return this.install();
    }
  }

  /** The bot a link is for: the one named, else the one set-up is about, else the one in use. */
  private username(id?: string): string | undefined {
    if (id) return this.bots.bots.find((b) => b.id === id)?.username;
    return this.setup?.view.bot?.username ?? this.active()?.username;
  }

  // ---------------------------------------------------------------- commands

  /** The Telegram actions that fit now, in a quick pick. */
  async menu(): Promise<void> {
    const bot = this.active();
    type Item = vscode.QuickPickItem & { run: () => Promise<unknown> };
    const items: Item[] = [];
    if (bot) {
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
      const people = allowedIds(readAccess(this.dir(bot.id)));
      items.push({ label: `$(person-add) ${people.length ? 'Allow Someone Else…' : 'Allow Someone…'}`, run: () => this.allowSomeone() });
      if (people.length) items.push({ label: '$(close) Remove Someone…', description: `${people.length} allowed`, run: () => this.removeSomeone(bot) });
    }
    for (const b of this.bots.bots.filter((x) => x.id !== bot?.id)) {
      items.push({ label: `$(arrow-swap) Use @${b.username}`, description: b.name, run: () => this.useBot(b.id) });
    }
    items.push({
      label: '$(plug) Add a Bot…',
      detail: bot ? undefined : 'Chat with Claude Code from Telegram, and approve what it does from your phone.',
      run: () => this.connect(),
    });
    if (bot) items.push({ label: `$(trash) Remove @${bot.username}…`, run: () => this.disconnect() });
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
   * Lets one more Telegram user message the bot in use: set-up in the Accounts view, at the step that waits for their
   * message. The session stops meanwhile, since one process at a time reads the bot's messages, and starts again after.
   */
  async allowSomeone(): Promise<void> {
    const bot = this.active();
    if (!bot) return this.connect();
    this.stopSetupWork();
    const resume = (this.setup?.resume ?? false) || (await this.pause());
    this.setup = { view: { stage: 'waiting', more: true, bot: { username: bot.username, name: bot.name } }, bot, resume };
    this.host.reveal();
    this.host.render();
    await this.waitForPerson();
  }

  /** Lets one of the people allowed to message the bot be taken off its list, in a quick pick. */
  private async removeSomeone(bot: SavedBot): Promise<void> {
    const known = this.people();
    const items = allowedIds(readAccess(this.dir(bot.id))).map((id) => ({
      label: known[id]?.name ?? `ID ${id}`,
      description: known[id]?.username ? `@${known[id].username}` : known[id] ? undefined : 'Allowed outside VS Code',
      id,
    }));
    const pick = await vscode.window.showQuickPick(items, { placeHolder: `Who may no longer message @${bot.username}` });
    if (pick) await this.removePerson(pick.id, bot.id);
  }

  /** Removes the bot in use, after asking in a dialog (the Accounts view asks in place). */
  async disconnect(): Promise<void> {
    const bot = this.active();
    if (!bot) return;
    const ok = await vscode.window.showWarningMessage(
      `Remove @${bot.username}?`,
      { modal: true, detail: 'Telegram remote turns off until you pick another bot, and VS Code forgets the bot token.' },
      'Remove',
    );
    if (ok) await this.removeBot(bot.id);
  }

  /**
   * Shows the session's terminal, or starts the session (connecting a bot first if there is none). A session that
   * stopped with an error is only shown: its terminal says why, and starting again blindly would likely fail the same
   * way. It starts again from the menu or the switch, or once its terminal is closed.
   */
  async open(): Promise<void> {
    if (!this.active()) return this.connect();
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

  /** Puts another saved bot in use. A session running starts again on it, in the same chat. */
  private async useBot(id: string): Promise<void> {
    const bot = this.bots.bots.find((b) => b.id === id);
    if (!bot || id === this.bots.active) return;
    const resume = await this.pause();
    await this.saveBots({ ...this.bots, active: id });
    this.host.log.info(`Telegram: @${bot.username} is the bot in use now.`);
    if (resume) await this.start({ resume: true });
  }

  /** Forgets a bot's token. Who may message it stays in its state folder, for if it is added again. */
  private async removeBot(id: string): Promise<void> {
    const bot = this.bots.bots.find((b) => b.id === id);
    if (!bot) return;
    if (id === this.bots.active) {
      this.stopSetupWork();
      this.setup = undefined;
      await this.stop();
    }
    await this.saveBots(withoutBot(this.bots, id));
    this.rejected.delete(id);
    this.checked.delete(id);
    this.host.log.info(`Removed the Telegram bot @${bot.username}.`);
  }

  // ---------------------------------------------------------------- getting this computer ready

  /**
   * The Telegram row's switch, with no bot yet: looks for what Telegram remote needs. Something missing: the view lists
   * it, with a button that installs it. All there: the bot token is next.
   */
  private async prepare(): Promise<void> {
    if (this.prep) return;
    this.prep = { stage: 'checking', needs: [] };
    this.host.render();
    const lacking = this.lacking();
    this.prep = { stage: lacking.length ? 'needs' : 'ready', needs: needList(lacking) };
    this.host.render();
    if (!lacking.length) await this.connect();
  }

  /**
   * Installs what prepare found missing, one at a time, then asks for the bot token. Cancel stops it (unprepare): the
   * installer under way ends, and nothing after it starts.
   */
  private async install(): Promise<void> {
    if (this.prep?.stage !== 'needs' || this.installing) return;
    const stop = new AbortController();
    this.installing = stop;
    try {
      for (const what of this.lacking()) {
        if (stop.signal.aborted) return;
        this.prep = { stage: 'installing', needs: needList(this.lacking()), installing: what };
        this.host.render();
        try {
          await this.installNeed(what, stop.signal);
        } catch (e) {
          // Cancelled: the box closed already.
          if (stop.signal.aborted) return;
          const why = (e as Error).message;
          this.host.log.error(`Telegram set-up: ${why}`);
          this.prep = { stage: 'needs', needs: needList(this.lacking()), error: why };
          this.host.render();
          return;
        }
      }
      if (stop.signal.aborted) return;
    } finally {
      if (this.installing === stop) this.installing = undefined;
    }
    this.prep = { stage: 'ready', needs: needList([]) };
    this.host.render();
    await this.connect();
  }

  /** Installs one thing Telegram remote needs; throws when it is still missing after, or when signal stops it. */
  private async installNeed(what: TelegramNeed, signal?: AbortSignal): Promise<void> {
    if (what === 'plugin') {
      await this.installPlugin(signal);
      return;
    }
    const name = NEED_NAMES[what];
    const cmd = installerCommand(what);
    this.host.log.info(`Installing ${name} for Telegram remote: ${cmd.file} ${cmd.args.join(' ')}`);
    await runInstaller(cmd, name, this.host.log, signal, INSTALL_TIMEOUT_MS);
    if (!this.has(what)) throw new Error(`${name} was installed, but VS Code cannot find it yet. Restart VS Code, then try again.`);
    this.host.log.info(`Installed ${name}.`);
  }

  /** What this computer lacks for Telegram remote, looked for now. */
  private lacking(): TelegramNeed[] {
    return TELEGRAM_NEEDS.filter((n) => !this.has(n));
  }

  private has(what: TelegramNeed): boolean {
    switch (what) {
      case 'claude': {
        if (findClaude(process.env)) return true;
        // Put in ~/.local/bin by its installer after VS Code started: claude runs from there from now on.
        const dir = installedClaudeDir();
        if (dir) setClaudeFallbackDir(dir);
        return !!dir;
      }
      case 'bun':
        return !!findBunDir();
      case 'plugin':
        return pluginInstalled(claudeHome());
    }
  }

  // ---------------------------------------------------------------- set-up

  /**
   * Checks a token with Telegram (installing the plugin first if it is missing), saves the bot and puts it in use, then
   * has someone allowed to message it.
   */
  private async checkToken(raw: string): Promise<void> {
    const st = this.setup;
    if (!st || st.view.stage !== 'token') return;
    const token = raw.trim();
    if (!isPlausibleBotToken(token)) return this.show(st, { ...st.view, error: BAD_TOKEN });
    const run = ++this.setupRun;
    const current = () => run === this.setupRun && this.setup === st;
    const saved = st.view.saved;
    let allowedAlready = false;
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
      // A session running before starts again on this bot, in the same chat, when set-up ends.
      st.resume = (st.resume ?? false) || (await this.pause());
      const bot: SavedBot = { id: botId(token), token, username: me.username, name: me.first_name };
      if (!this.ctx.globalState.get<string>(FIRST_BOT_KEY)) await this.ctx.globalState.update(FIRST_BOT_KEY, bot.id);
      await this.saveBots(withBot(this.bots, bot));
      this.rejected.delete(bot.id);
      this.checked.set(bot.id, token);
      this.prep = undefined;
      const moved = forgetSavedBotToken(telegramStateDir());
      if (moved.length) {
        this.host.log.info(`Took the bot token out of ${moved.join(', ')}: only the Telegram session started from VS Code runs the bot now.`);
      }
      this.host.log.info(`Connected the Telegram bot @${me.username}; it is the bot in use.`);
      st.bot = bot;
      // Someone may message this bot already (it was saved before): set-up is done.
      allowedAlready = anyoneAllowed(readAccess(this.dir(bot.id)));
      if (!allowedAlready) {
        this.show(st, { stage: 'waiting', bot: { username: bot.username, name: bot.name } });
        await this.waitForPerson();
      }
    } catch (e) {
      if (!current()) return;
      const why = e instanceof TelegramError && e.code === 401 ? 'Telegram did not accept this token. Copy it again from @BotFather.' : (e as Error).message;
      this.show(st, { stage: 'token', saved, error: why });
      return;
    }
    // Outside the try: a session that fails to start says so, and the bot stays saved.
    if (allowedAlready && current()) await this.endSetup(true);
  }

  /** Waits for a direct message to the bot, then asks in the view whether its sender may message it. */
  private async waitForPerson(): Promise<void> {
    const st = this.setup;
    const bot = st?.bot;
    const view = st?.view.bot;
    if (!st || !bot || !view || (st.view.stage !== 'waiting' && st.view.stage !== 'confirm')) return;
    this.stopSetupWork();
    const run = this.setupRun;
    const current = () => run === this.setupRun && this.setup === st;
    const base = { stage: 'waiting' as const, more: st.view.more, bot: view };
    st.sender = undefined;
    const other = livePoller(this.dir(bot.id));
    if (other !== undefined) {
      return this.show(st, { ...base, error: `Another Claude session runs @${bot.username} (process ${other}), maybe in another window. Stop it, then try again.` });
    }
    this.show(st, base);
    const abort = new AbortController();
    st.abort = abort;
    try {
      const sender = await waitForSender(bot.token, abort.signal);
      if (!current()) return;
      if (!sender) return this.show(st, { ...base, expired: true });
      st.sender = sender;
      const u = sender.user;
      this.show(st, { ...base, stage: 'confirm', person: { id: String(u.id), name: fullName(u), username: u.username, text: sender.text, at: Date.now() } });
    } catch (e) {
      if (abort.signal.aborted || !current()) return;
      const why =
        e instanceof TelegramError && e.code === 409
          ? 'Another program reads this bot’s messages, maybe a Claude session in another window. Stop it, then try again.'
          : (e as Error).message;
      this.show(st, { ...base, error: why });
    }
  }

  /**
   * Allows whoever confirm shows: they are added to the bot's allowlist, and everyone else is turned away. That ends
   * set-up: the popup closes, and a first connection starts the session.
   */
  private async allowPerson(): Promise<void> {
    const st = this.setup;
    const s = st?.sender;
    const bot = st?.bot;
    if (!st || !s || !bot || st.view.stage !== 'confirm') return;
    st.sender = undefined;
    const dir = this.dir(bot.id);
    writeAccess(dir, allowSender(readAccess(dir), String(s.user.id)));
    await this.ctx.globalState.update(PEOPLE_KEY, { ...this.people(), [String(s.user.id)]: { name: fullName(s.user), username: s.user.username, addedAt: Date.now() } });
    this.host.log.info(`Telegram: ${personName(s.user)} (${s.user.id}) may message @${bot.username}.`);
    void sendWithKeyboard(
      bot.token,
      s.chatId,
      'Connected. While Claude Code’s Telegram session runs in VS Code, what you send here goes to it.\n\n' +
        'The buttons below show the usage left and switch Claude accounts.',
      mainKeyboard(),
    ).catch(() => undefined);
    void this.setMenu(bot);
    await this.endSetup(true);
  }

  /** Ends set-up. done: it finished; a first connection then starts the session. A session it stopped starts again. */
  private async endSetup(done: boolean): Promise<void> {
    const st = this.setup;
    if (!st) return;
    this.stopSetupWork();
    this.setup = undefined;
    this.host.render();
    if (st.resume) await this.start({ resume: true });
    else if (done && !st.view.more && this.active()) await this.start();
  }

  /** Takes someone off a bot's allowlist. The plugin reads access.json on every message: no restart is needed. */
  private async removePerson(id: string, bot: string | undefined): Promise<void> {
    if (!bot || !this.bots.bots.some((b) => b.id === bot)) return;
    const dir = this.dir(bot);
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
   * Starts the session in a terminal: claude --channels, with the bot token, the bot's state folder and Bun's folder in
   * its environment only. resume: in the chat of the session before (same folder, same id), if it wrote one.
   */
  async start(opts: { resume?: boolean } = {}): Promise<void> {
    this.dropEnded();
    if (this.terminal) {
      this.terminal.show();
      return;
    }
    const bot = this.active();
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

    const dir = this.dir(bot.id);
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
    try {
      const patched = patchPlugin(claudeHome());
      if (patched === 'done') this.host.log.info('Patched the Telegram plugin: in this session, /start, /help and /status reach VS Code, which answers them.');
      if (patched === 'unknown') this.host.log.warn('Could not patch the Telegram plugin (its code is not as expected): it answers /start, /help and /status itself.');
    } catch (e) {
      this.host.log.warn(`Could not patch the Telegram plugin: ${(e as Error).message}. It answers /start, /help and /status itself.`);
    }
    const prompts = await this.promptsFor(prev?.prompts);
    const p = pathWith(process.env, bunDir);
    const windowsScript = process.platform === 'win32' && /\.(cmd|bat)$/i.test(claude);
    const args = sessionArgs(id, resume, prompts?.settings);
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
      env: {
        [BOT_TOKEN_VAR]: bot.token,
        TELEGRAM_STATE_DIR: dir,
        [OWN_COMMANDS_VAR]: '1',
        [p.key]: p.value,
        ...(prompts ? { [PROMPTS_VAR]: `http://127.0.0.1:${prompts.port}`, [PROMPTS_KEY_VAR]: prompts.key } : {}),
      },
      // Not brought back by VS Code after a restart: it would come back as a shell, without claude.
      isTransient: true,
    });
    this.sessionBot = bot.id;
    await this.saveSession({ id, cwd, ...(prompts ? { prompts: { port: prompts.port, key: prompts.key } } : {}) });
    this.typing?.dispose();
    this.typing = new Typing(id, bot.token, this.host);
    this.terminal.show();
    void this.setMenu(bot);
    this.host.log.info(`Started the Telegram session for @${bot.username} in ${cwd}${resume ? ', in the same chat as before' : ''}.`);
    await this.saveBots({ ...this.bots, bots: this.bots.bots.map((b) => (b.id === bot.id ? { ...b, usedAt: Date.now() } : b)) });
    for (const ms of START_CHECKS_MS) {
      const t = setTimeout(() => {
        this.checks.delete(t);
        this.host.render();
      }, ms);
      this.checks.add(t);
    }
  }

  /**
   * Gets VS Code ready to show the session's permission prompts and questions on Telegram (see telegramPrompts.ts): the
   * plugin patched to hand them over, the server listening, and the settings file with the hook. Undefined when one of
   * these fails: then the plugin passes on only the prompts Claude Code relays to it, and Claude asks in replies.
   */
  private async promptsFor(saved?: { port: number; key: string }): Promise<{ port: number; key: string; settings: string } | undefined> {
    try {
      const patched = patchPluginPrompts(claudeHome());
      if (patched === 'unknown') {
        this.host.log.warn('Could not patch the Telegram plugin to show prompts and questions (its code is not as expected): Telegram gets only the prompts Claude Code relays, with Allow and Deny.');
        return undefined;
      }
      if (patched === 'done') this.host.log.info('Patched the Telegram plugin: in this session, VS Code shows permission prompts and questions on Telegram, with all their choices.');
      const at = await this.prompts.listen(saved);
      fs.mkdirSync(this.host.storageDir, { recursive: true });
      const settings = path.join(this.host.storageDir, 'telegram-prompts.json');
      fs.writeFileSync(settings, JSON.stringify(hookSettings(at.port, at.key), null, 2), { mode: 0o600 });
      return { ...at, settings };
    } catch (e) {
      this.host.log.warn(`Could not get prompts and questions ready for Telegram: ${(e as Error).message}. Telegram gets only the prompts Claude Code relays.`);
      return undefined;
    }
  }

  /** Closes the session's terminal and waits until it is gone; its state stays, so it can start again in the same chat. */
  private async close(): Promise<void> {
    const t = this.terminal;
    if (!t) return;
    const bot = this.sessionBot;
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
      this.sessionBot = undefined;
      // The plugin's server should end with claude. If it is still there, it would keep the bot's messages.
      const left = bot ? livePoller(this.dir(bot)) : undefined;
      if (left !== undefined) await stopPoller(left, this.host.log);
    } finally {
      this.restarting = false;
    }
  }

  // ---------------------------------------------------------------- /switch, /next, /previous, /quota, /accounts

  /**
   * Whether a command read in a transcript is one for this window to answer: it is in the transcript of the session
   * running here, and its sender may message the bot in use.
   */
  commandFor(file: string, userId: string): boolean {
    const st = this.alive() ? this.session() : undefined;
    const bot = this.active();
    if (!st || !bot || this.sessionBot !== bot.id) return false;
    const mine = transcriptFile(this.host.projectsDir(), st.id);
    const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
    if (!mine || norm(mine) !== norm(file)) return false;
    return allowedSenders(readAccess(this.dir(bot.id))).includes(userId);
  }

  /** Answers in a chat of the bot in use, with buttons under the message box. Failures are only logged. */
  async say(chatId: string, text: string, keyboard: ReplyKeyboard = mainKeyboard()): Promise<void> {
    const bot = this.active();
    if (!bot) return;
    await sendWithKeyboard(bot.token, chatId, text, keyboard).catch((e) =>
      this.host.log.warn(`Telegram: could not answer in ${chatId}: ${(e as Error).message}`),
    );
  }

  /**
   * Puts the commands the extension answers in the bot's menu, in the chat of each person allowed: a chat's own menu comes before
   * the one the plugin sets each time it starts. Failures are only logged.
   */
  private async setMenu(bot: SavedBot): Promise<void> {
    for (const id of allowedSenders(readAccess(this.dir(bot.id)))) {
      await setChatCommands(bot.token, id, BOT_MENU).catch((e) => this.host.log.warn(`Telegram: could not set the bot's menu for ${id}: ${(e as Error).message}`));
    }
  }

  /** Tells everyone allowed to message the bot in use, on Telegram. Failures are only logged. */
  private async notify(text: string): Promise<void> {
    const bot = this.active();
    if (!bot) return;
    for (const id of allowedSenders(readAccess(this.dir(bot.id)))) {
      await sendMessage(bot.token, id, text).catch((e) => this.host.log.warn(`Telegram: could not message ${id}: ${(e as Error).message}`));
    }
  }

  // ---------------------------------------------------------------- the plugin

  /** Installs the telegram plugin into Claude Code (user scope) when it is not there, with a notification meanwhile. */
  private async ensurePlugin(): Promise<void> {
    if (pluginInstalled(claudeHome())) return;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Installing Claude Code’s Telegram plugin…' }, () =>
      this.installPlugin(),
    );
  }

  /**
   * Installs the telegram plugin into Claude Code (user scope), adding its marketplace first if Claude Code lacks it.
   * signal stops it (Cancel): it throws INSTALL_CANCELLED then.
   */
  private async installPlugin(signal?: AbortSignal): Promise<void> {
    const claude = (args: string[]) => runClaude(args, process.env, this.host.storageDir, PLUGIN_INSTALL_TIMEOUT_MS, signal);
    const install = () => claude(['plugin', 'install', TELEGRAM_PLUGIN, '--scope', 'user']);
    let run = await install();
    if (signal?.aborted) throw new Error(INSTALL_CANCELLED);
    if (run.code !== 0 && /marketplace/i.test(run.stdout + run.stderr) && /not found/i.test(run.stdout + run.stderr)) {
      this.host.log.info(`Adding the plugin marketplace ${TELEGRAM_MARKETPLACE}.`);
      await claude(['plugin', 'marketplace', 'add', TELEGRAM_MARKETPLACE]);
      run = await install();
      if (signal?.aborted) throw new Error(INSTALL_CANCELLED);
    }
    if (run.code !== 0 || !pluginInstalled(claudeHome())) {
      const why = run.failure ?? (run.stderr || run.stdout).trim().split('\n').pop()?.trim() ?? `exit code ${run.code}`;
      throw new Error(`Could not install the Telegram plugin: ${why}`);
    }
    this.host.log.info(`Installed the Claude Code plugin ${TELEGRAM_PLUGIN}.`);
  }

  // ---------------------------------------------------------------- storage

  /**
   * Reads the saved bots (moving the one bot the first release kept), asks Telegram whether it still takes each new
   * token, and follows the bot in use: another window may have put another one in use, or removed it.
   */
  private async load(): Promise<void> {
    const raw = await this.ctx.secrets.get(BOTS_KEY);
    const legacy = raw ? undefined : await this.ctx.secrets.get(LEGACY_BOT_KEY);
    this.bots = parseBots(raw, legacy);
    if (!raw && legacy) {
      // The bot kept before keeps the plugin's own state folder, and who may message it.
      if (this.bots.active && !this.ctx.globalState.get(FIRST_BOT_KEY)) await this.ctx.globalState.update(FIRST_BOT_KEY, this.bots.active);
      if (this.bots.bots.length) await this.ctx.secrets.store(BOTS_KEY, JSON.stringify(this.bots));
      await this.ctx.secrets.delete(LEGACY_BOT_KEY);
    }
    this.watch();
    this.host.render();
    await this.follow().catch((e) => this.host.log.error(`Telegram session: ${(e as Error).message}`));
    await this.checkTokens();
  }

  /** The session runs on the bot in use: once another is in use, it starts again on that one; with none, it stops. */
  private async follow(): Promise<void> {
    if (!this.alive() || !this.sessionBot || this.sessionBot === this.bots.active) return;
    const bot = this.active();
    if (!bot) {
      this.host.log.info('The Telegram bot in use was removed in another window: stopping the session.');
      return this.stop();
    }
    this.host.log.info(`@${bot.username} was put in use in another window: starting the Telegram session again on it.`);
    await this.close();
    await this.start({ resume: true });
  }

  /** Asks Telegram about each token not asked about yet: one revoked in @BotFather shows as rejected. */
  private async checkTokens(): Promise<void> {
    await Promise.all(
      this.bots.bots
        .filter((b) => this.checked.get(b.id) !== b.token)
        .map(async (b) => {
          this.checked.set(b.id, b.token);
          try {
            await getMe(b.token);
            this.rejected.delete(b.id);
          } catch (e) {
            if (!(e instanceof TelegramError && e.code === 401)) return; // offline: no news
            this.rejected.add(b.id);
            this.host.log.warn(`Telegram no longer accepts the token of @${b.username}. Paste a new one from @BotFather.`);
          }
        }),
    );
    this.host.render();
  }

  private async saveBots(s: SavedBots): Promise<void> {
    this.bots = s;
    await this.ctx.secrets.store(BOTS_KEY, JSON.stringify(s));
    this.watch();
    this.host.render();
  }

  /** Who may message the bot in use, and which process holds it, change the Telegram row: draw it again at once. */
  private watch(): void {
    const dir = this.bots.active ? this.dir(this.bots.active) : undefined;
    if (dir === this.watching) return;
    this.watcher?.dispose();
    this.watcher = undefined;
    this.watching = dir;
    if (!dir) return;
    const files = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), '{access.json,bot.pid}'));
    const redraw = () => this.host.render();
    const subs = [files.onDidCreate(redraw), files.onDidChange(redraw), files.onDidDelete(redraw)];
    this.watcher = { dispose: () => [...subs, files].forEach((d) => d.dispose()) };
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

/** Each thing Telegram remote needs, in install order, and whether it is there. */
function needList(lacking: readonly TelegramNeed[]): TelegramPrepView['needs'] {
  return TELEGRAM_NEEDS.map((what) => ({ what, ok: !lacking.includes(what) }));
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
