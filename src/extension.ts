import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  Account,
  accountForEmail,
  accountForName,
  briefUsage,
  claudeConfigFile,
  credentialsFile,
  earliestReset,
  formatDuration,
  formatTime,
  freeDefaultName,
  hasToken,
  isAvailable,
  isLimited,
  isPlainEmail,
  isPlausibleToken,
  lastErrorLine,
  Limit,
  limitLabel,
  loginBlock,
  loginCanMove,
  LoginInfo,
  nameTakenBy,
  normalizeToken,
  oldUsageLogins,
  overUntil,
  overWindow,
  parseLoginInfo,
  parseSwitchAt,
  pickBeforeLimit,
  pickNext,
  readEnvVar,
  readTokenFromEnvVars,
  sameName,
  sameQuota,
  SESSIONS_SCOPE,
  StoredLogin,
  SwitchAt,
  SWITCH_AT_DEFAULT,
  switchAtFrom,
  switchAtShort,
  switchAtWords,
  TranscriptEvent,
  usageLabel,
  withoutToken,
  withToken,
} from './core';
import { SwitchBroadcast } from './broadcast';
import { BusySessions } from './busy';
import { bundledClaudeDir, claudeFallbackDir, claudeOnPath, installedClaudeDir, pathKey, setClaudeFallbackDir } from './claudePath';
import { ChatProcess, claudeChatsOf } from './claudeChats';
import { canReopenClaudeTabs, reopenClaudeTabs } from './claudeTabs';
import { afterCheck, nextCheckAt, UsageVia } from './throttle';
import { findVsCodeConsoleHost, LoginRun, setVsCodeConsoleHost, SetupTokenRun, SignInCancelled, SignInFailed } from './signin';
import { AccountStore } from './store';
import { TELEGRAM_ACTIONS, TelegramAction, TelegramChannel } from './telegram';
import { AccountMark, accountsKeyboard, accountsNamed, BotCommand, ReplyKeyboard } from './telegramSetup';
import { TerminalToken } from './terminalEnv';
import { fetchLoginUsage, fetchUsage, loginStatus, logout, readStoredLogin, signInWithRefreshToken, UsageResult } from './usage';
import { AccountsView, describe, liveWindows, SignInState, SwitchNote, UsageEntry, usageSummary, Using, ViewMessage, ViewState } from './view';
import { TranscriptWatcher } from './watcher';

const CLAUDE_SECTION = 'claudeCode';
const ENV_KEY = 'environmentVariables';
const LAST_SWITCH_KEY = 'claudeAccounts.lastSwitchAt';
/** The usage limit Claude Code's own login hit (a Limit), as its sessions reported it or as marked by hand. */
const LOGIN_LIMIT_KEY = 'claudeAccounts.loginLimit';
/** The /login account (a LoginInfo) last seen, to notice when another Claude account signs in. */
const LOGIN_ACCOUNT_KEY = 'claudeAccounts.loginAccount';
/** accountUuid of a login the user unlinked by hand: no account is linked to it on its own again. */
const NO_AUTO_LINK_KEY = 'claudeAccounts.noAutoLink';
/** "accountUuid|account id" pairs the user was already asked to link by name: each is asked once. */
const NAME_LINK_ASKED_KEY = 'claudeAccounts.nameLinkAsked';
/** "id|id" pairs of accounts the user said are not one Claude account, though their usage looked alike. */
const NOT_SAME_KEY = 'claudeAccounts.notSameAccount';
/** Said wherever an account token is in use: Claude Code refuses Remote Control on it (the token only has user:inference). */
const NO_REMOTE_CONTROL = 'Remote Control does not work with an account token: use Claude Code login for it.';
const USE_LOGIN = 'Use Claude Code Login';
/** Context key the view title and command palette use to show the right auto-switch command. */
const AUTO_SWITCH_CONTEXT = 'claudeAccounts.autoSwitchOn';
/** True while usage checks run: the view's title bar then shows a spinner in place of Refresh Usage. */
const USAGE_LOADING_CONTEXT = 'claudeAccounts.usageLoading';
/** Errors older than this when first read are history, not news. */
const RECENT_EVENT_MS = 10 * 60 * 1000;
/** What the bot says to /start and /help, in place of the plugin's words about pairing codes. */
const BOT_HELP =
  'This bot talks to Claude Code in VS Code. Send a message to give Claude work; it asks here before it runs a command.\n\n' +
  'The buttons below: 📊 Quota shows the usage left, 📋 Accounts lists your Claude accounts, ⬅️ Previous and Next ➡️ switch accounts.';
/** A command to the bot older than this was answered before: a transcript's tail is read again at start. */
const BOT_COMMAND_FRESH_MS = 2 * 60 * 1000;
/** While a restart after a switch waits for Claude sessions to finish their turn, they are checked this often. */
const RESTART_POLL_MS = 5_000;
/** How long the claude process of a Claude tab just closed may take to end: looked at sooner, it seems still open. */
const CLOSED_CHAT_EXIT_MS = 3_000;
/** What switchingTo holds while a switch goes to Claude Code's own login with no account linked to it. */
const SWITCHING_TO_LOGIN = '/login';
/** claudeAccounts.afterSwitch values that restart Claude sessions after a switch (see restartWhenIdle). */
const RESTART_MODES = new Set(['restartClaude', 'restartExtensions', 'reloadWindow']);
const NONE_LEFT_WARN_INTERVAL_MS = 10 * 60 * 1000;
const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;
const USAGE_KEY = 'claudeAccounts.usage';
/** How old a usage reading may get before the focused window asks again. Each check is a small request through Claude Code. */
const USAGE_TTL_MS = 10 * 60 * 1000;
/**
 * A saved login whose /usage worked within this is trusted to work when its account is switched to, so the switch skips
 * the /usage check, which takes seconds. A little over USAGE_TTL_MS: the focused window reads usage about that often.
 */
const LOGIN_TRUSTED_MS = 15 * 60 * 1000;
/** How many usage checks run at once. Each one is a claude process for a few seconds. */
const USAGE_PARALLEL = 4;
/**
 * An account picked by hand while already at an auto-switch threshold, and until when the windows over it last:
 * a switch before the limit does not undo that choice before then.
 */
const HAND_PICK_KEY = 'claudeAccounts.handPick';
/** The settings of the auto-switch thresholds, one per plan window (see switchAtFrom). */
const SWITCH_AT_SETTINGS: Readonly<Record<keyof SwitchAt, string>> = { five_hour: 'switchAt5HourPercent', seven_day: 'switchAtWeeklyPercent' };
/** The single percent for both windows of 0.5.12 and before: still read while the two above are not set. */
const SWITCH_AT_LEGACY = 'switchAtPercent';
const SWITCH_AT_KEYS = [...Object.values(SWITCH_AT_SETTINGS), SWITCH_AT_LEGACY];
/**
 * The last automatic switch (SwitchNote), with toId, the account it went to (none: Claude Code's login with no account
 * linked). Kept in globalState: by default every switch restarts the extensions, and the note must outlive that.
 */
const SWITCH_NOTE_KEY = 'claudeAccounts.switchNote';
/** When a window last asked about logins saved by 0.5.3 or 0.5.4 (see askAboutOldLogins): all windows ask once a day. */
const OLD_LOGINS_ASKED_KEY = 'claudeAccounts.oldLoginsAskedAt';
const OLD_LOGINS_ASK_GAP_MS = 24 * 3600_000;
/** The Claude Code extension, whose claude program is used when there is none on the PATH. */
const CLAUDE_EXTENSION_ID = 'anthropic.claude-code';
/** No switch before the limit sooner than this after the last switch, so stale readings cannot make it go round. */
const BEFORE_LIMIT_GAP_MS = 5 * 60_000;
/** A switch before the limit goes only to an account whose reading is at most this old. */
const BEFORE_LIMIT_MAX_AGE_MS = 3 * USAGE_TTL_MS;
/** How long a window may hold the lock for moving logins. Each move is a claude process of a few seconds, with a minute to time out. */
const LOGIN_MOVE_LOCK_MS = 4 * 60_000;

/** Where a new token comes from. */
type TokenSource = 'openBrowser' | 'copyLink' | 'paste';

/** The way to get the token when the caller already chose it: the Accounts view passes { source }. */
function chosenSource(arg: unknown): TokenSource[] | undefined {
  const s = (arg as { source?: unknown } | undefined)?.source;
  return s === 'openBrowser' || s === 'copyLink' || s === 'paste' ? [s] : undefined;
}

/** One answer of a confirmation (see Controller.confirm); run does what it says. */
type Choice = vscode.QuickPickItem & { run?: () => Promise<unknown> };

/** A browser sign-in that is running: claude setup-token or claude auth login. */
type SignInRun = { readonly url: Promise<string>; cancel(): void };

export function activate(ctx: vscode.ExtensionContext): void {
  const controller = new Controller(ctx);
  ctx.subscriptions.push(controller);
  void controller.init();
}

export function deactivate(): void {
  /* disposables are registered on the context */
}

class Controller implements vscode.Disposable {
  private readonly log = vscode.window.createOutputChannel('Claude Accounts', { log: true });
  private readonly store: AccountStore;
  private readonly view: AccountsView;
  private readonly status = vscode.window.createStatusBarItem('claudeAccounts.status', vscode.StatusBarAlignment.Right, 100);
  private readonly disposables: vscode.Disposable[] = [];
  private watcher?: TranscriptWatcher;
  /** Tells the other windows about a switch here, and hears about theirs. */
  private readonly broadcast: SwitchBroadcast;
  /** Set while a restart after a switch is waiting (see restartWhenIdle). */
  private restartTimer?: NodeJS.Timeout;
  /** The restart waiting follows a switch away from an account that ran out, here or in another window (see restartWhenIdle). */
  private restartForLimit = false;
  /** When the latest switch the restart follows happened: chats started before it run on the previous account. */
  private restartSince = 0;
  /** A switch the restart follows was made in this window, not only announced by another one. */
  private restartHere = false;
  /** Shown while the restart after a switch waits for Claude to finish its turn (see showQueued). */
  private queuedNotice?: { here: boolean; report: (message: string) => void; close: () => void };
  /** Set while a switch away from an account that ran out runs (see forLimit). */
  private limitSwitch = false;
  /** The targets of the switches under way, latest last: an account id, or SWITCHING_TO_LOGIN (see showSwitching). */
  private readonly switchingTo: string[] = [];
  private currentId: string | undefined;
  private switchQueue: Promise<unknown> = Promise.resolve();
  private lastNoneLeftWarn = 0;
  private ticking = false;
  private signIn?: { run: SignInRun; state: SignInState };
  /** Accounts whose usage check is queued or running. */
  private readonly usageChecking = new Set<string>();
  /** What USAGE_LOADING_CONTEXT was last set to. */
  private usageLoadingShown = false;
  /** Claude Code's /login account, from its global config. undefined: not read yet or unreadable; null: nobody signed in. */
  private loginInfo: LoginInfo | null | undefined;
  /** File, mtime and size of the global config when it was last read. */
  private loginInfoStamp = '';
  /** Pairs of accounts already asked about this session (see findSameAccounts), and whether a question is open. */
  private readonly sameAsked = new Set<string>();
  private sameAsking = false;
  /** The token in VS Code's terminals (claudeAccounts.useInTerminals). */
  private readonly terminal: TerminalToken;
  /** The last "no account to switch to before the limit" logged, so the 30-second tick says it once. */
  private beforeLimitNote = '';
  /** Set while saved logins move (see moveLoginTo): no usage check may renew one of them meanwhile. */
  private movingLogins = false;
  /**
   * The Claude account id of the login in /login, from the saved login itself (.credentials.json), which a move updates
   * at once; Claude Code's global config may name the previous account for a while. Undefined where it is not readable.
   */
  private mainLoginUuid: string | undefined;
  /** The plan of the login in /login (subscriptionType in its saved login), where it is readable. */
  private mainLoginPlan: string | undefined;
  /** The plan of each account's saved login, by account id (see refreshPlans). */
  private readonly savedPlans: Record<string, string> = {};
  /** Looking into or asking about logins saved by 0.5.3 or 0.5.4 (see askAboutOldLogins). */
  private oldLoginsAsking = false;
  /** Claude Code's telegram plugin, run in a terminal session of this window. */
  private readonly telegram: TelegramChannel;

  constructor(private readonly ctx: vscode.ExtensionContext) {
    this.store = new AccountStore(ctx);
    this.terminal = new TerminalToken(ctx.environmentVariableCollection);
    this.telegram = new TelegramChannel(ctx, {
      log: this.log,
      render: () => this.render(),
      reveal: () => void vscode.commands.executeCommand(`${AccountsView.id}.focus`).then(undefined, () => undefined),
      projectsDir: () => this.projectsDir(),
      syncTerminal: () => this.syncTerminal(),
      accountLabel: () => this.store.get(this.currentId ?? '')?.label ?? (this.using() === 'login' ? (this.loginAccount()?.label ?? "Claude Code's login") : undefined),
      storageDir: ctx.globalStorageUri.fsPath,
    });
    this.view = new AccountsView(ctx.extensionUri, () => this.viewState(), (m) => void this.onViewMessage(m));
    this.broadcast = new SwitchBroadcast(
      ctx.globalStorageUri.fsPath,
      (limit) => this.onOtherWindowSwitched(limit),
      (m) => this.log.info(m),
    );
    this.status.name = 'Claude Accounts';
    this.status.command = 'claudeAccounts.pick';
  }












  async init(): Promise<void> {
    this.disposables.push(
      vscode.window.registerWebviewViewProvider(AccountsView.id, this.view),
      this.log,
      this.store,
      this.status,
      this.broadcast,
      this.telegram,
      { dispose: () => clearTimeout(this.restartTimer) },
    );
    this.registerCommands();
    this.broadcast.start();
    this.findBundledClaude();
    this.disposables.push(vscode.extensions.onDidChange(() => this.findBundledClaude()));
    if (process.platform === 'win32') setVsCodeConsoleHost(findVsCodeConsoleHost(vscode.env.appRoot));

    this.disposables.push(
      this.store.onDidChange(() => {
        this.render();
        this.syncTerminal(); // a rename changes the name in the terminals' hover
      }),
      this.ctx.secrets.onDidChange(() => void this.refreshCurrent()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration(`${CLAUDE_SECTION}.${ENV_KEY}`)) {
          void this.refreshCurrent();
          if (this.watcher && this.watcher.dir !== this.projectsDir()) this.startWatcher();
        }
        if (e.affectsConfiguration('claudeAccounts.projectsDir')) this.startWatcher();
        if (e.affectsConfiguration('claudeAccounts.useInTerminals')) this.syncTerminal();
        if (e.affectsConfiguration('claudeAccounts.autoSwitch') || SWITCH_AT_KEYS.some((k) => e.affectsConfiguration(`claudeAccounts.${k}`))) {
          this.syncAutoSwitchContext();
          this.render();
          void this.switchBeforeLimit();
        }
      }),
      vscode.window.onDidChangeWindowState((s) => {
        if (s.focused) void this.tick();
      }),
    );
    const timer = setInterval(() => void this.tick(), 30_000);
    this.disposables.push({ dispose: () => clearInterval(timer) });

    this.syncAutoSwitchContext();
    await this.refreshMainLogin();
    await this.refreshCurrent();
    // After refreshCurrent, so a session it brings back gets the account in use. Not awaited: it may ask something.
    void this.telegram.init();
    this.startWatcher();
    await this.tick();
  }

  /**
   * Finds the claude program that comes with the Claude Code extension, for when claude is not on the PATH (Claude Code
   * installed only as a VS Code extension), else the one Claude Code's installer put in ~/.local/bin after VS Code
   * started. Again when extensions change: an update moves it to a new folder.
   */
  private findBundledClaude(): void {
    const bundled = bundledClaudeDir(vscode.extensions.getExtension(CLAUDE_EXTENSION_ID)?.extensionPath);
    const dir = bundled ?? installedClaudeDir();
    if (dir === claudeFallbackDir()) return;
    setClaudeFallbackDir(dir);
    if (dir && !claudeOnPath(process.env)) {
      this.log.info(`claude is not on the PATH: using ${bundled ? 'the one that comes with the Claude Code extension' : 'the one its installer put'} (${dir}).`);
    }
  }

  dispose(): void {
    this.closeQueued();
    this.signIn?.run.cancel();
    this.watcher?.dispose();
    for (const d of this.disposables) d.dispose();
  }

  // ---------------------------------------------------------------- state and rendering

  private viewState(): ViewState {
    return {
      accounts: this.store.list(),
      currentId: this.currentId,
      now: Date.now(),
      autoSwitch: this.autoSwitchOn(),
      switchAt: this.switchAt(),
      switched: this.switchNote(),
      signIn: this.signIn?.state,
      usage: this.usageEntries(),
      usageLoading: this.usageChecking.size > 0,
      usageChecking: [...this.usageChecking],
      using: this.using(),
      loginBlock: this.loginBlock(),
      loginEmail: this.loginInfo?.email,
      loginDisplayName: this.loginInfo?.name ?? this.loginInfo?.fullName,
      loginSignedOut: this.loginInfo === null,
      version: String(this.ctx.extension.packageJSON.version ?? ''),
      switching: this.switchingTo.at(-1),
      plans: Object.fromEntries(this.store.list().map((a) => [a.id, this.planOf(a)])),
      loginPlan: this.mainLoginPlan,
      telegram: this.telegram.view(),
    };
  }

  /** What new sessions use: an account from the list, Claude Code's own login (no token set), or a token not in the list. */
  private using(): Using {
    if (!this.settingToken()) return 'login';
    return this.currentId ? 'account' : 'other';
  }

  /** The account linked to Claude Code's own login: the same Claude account, so its limits count for the login too. */
  private loginAccount(): Account | undefined {
    return this.store.list().find((a) => a.login);
  }

  /** The usage limit Claude Code's own login hit, as its sessions reported it or as marked by hand. */
  private loginLimit(): Limit | undefined {
    const v = this.ctx.globalState.get<unknown>(LOGIN_LIMIT_KEY);
    return v && typeof v === 'object' && typeof (v as Limit).until === 'number' ? (v as Limit) : undefined;
  }

  private setLoginLimit(limit: Limit | undefined): Thenable<void> {
    return this.ctx.globalState.update(LOGIN_LIMIT_KEY, limit);
  }

  /** What keeps Claude Code's own login out of usage now: its own limit or the linked account's. */
  private loginBlock(now = Date.now()): Limit | undefined {
    return loginBlock(this.loginLimit(), this.loginAccount(), now);
  }

  /**
   * How to name the login in messages: the linked account, or the email it signs in with. With a link, the email is
   * added when the account is named otherwise: the login signs in to that email whatever the link says.
   */
  private loginName(): string | undefined {
    const linked = this.loginAccount();
    const name = this.loginInfo?.name ?? this.loginInfo?.fullName;
    const email = this.loginInfo?.email;
    if (linked) return email && !sameName(email, linked.label) ? `"${linked.label}", ${email}` : `"${linked.label}"`;
    return name && email ? `${name}, ${email}` : (name ?? email);
  }

  /**
   * Whether using this account means using Claude Code's own login: it is the account /login signs in to, and someone
   * is signed in. The login is the same Claude account as its token, and only the login can start Remote Control.
   */
  private usesLogin(a: Account): boolean {
    if (!a.login || this.loginInfo === null) return false;
    // Linked by mistake to a login of another Claude account: its own saved login says which account it is.
    const inLogin = this.loginUuid();
    return !(a.usageLogin?.uuid && inLogin && a.usageLogin.uuid !== inLogin);
  }

  /**
   * The Claude account id of the login in /login: from the saved login, which a move updates at once, else from Claude
   * Code's global config.
   */
  private loginUuid(): string | undefined {
    return this.mainLoginUuid ?? this.loginInfo?.uuid;
  }

  /**
   * Whether the account's saved login is the one in /login now: moved there (moveLoginTo), its own folder is empty.
   * The account is then used, and its usage read, through /login, linked to it or not.
   */
  private loginIsInMain(a: Account): boolean {
    return !!a.usageLogin?.uuid && a.usageLogin.uuid === this.loginUuid();
  }

  /** Reads which Claude account the login in /login belongs to, from the saved login (see mainLoginUuid). */
  private async refreshMainLogin(): Promise<void> {
    const login = await readStoredLogin(this.claudeConfigDir());
    if (login?.accountUuid === this.mainLoginUuid && login?.subscriptionType === this.mainLoginPlan) return;
    this.mainLoginUuid = login?.accountUuid;
    this.mainLoginPlan = login?.subscriptionType;
    this.render();
  }

  /**
   * Reads the plan of each saved login from its folder (subscriptionType in .credentials.json), for the view: an Ultra
   * plan has a weekly limit only, which the view says. Where Claude Code keeps logins out of files, none is known.
   */
  private async refreshPlans(): Promise<void> {
    let changed = false;
    const seen = new Set<string>();
    for (const a of this.store.list()) {
      if (!a.usageLogin) continue;
      seen.add(a.id);
      const plan = (await readStoredLogin(this.usageLoginDir(a.id)))?.subscriptionType;
      if (plan === this.savedPlans[a.id]) continue;
      if (plan) this.savedPlans[a.id] = plan;
      else delete this.savedPlans[a.id];
      changed = true;
    }
    for (const id of Object.keys(this.savedPlans)) {
      if (seen.has(id)) continue;
      delete this.savedPlans[id];
      changed = true;
    }
    if (changed) this.render();
  }

  /** The plan of the account, from the login it is used or read through: /login's, else its saved login's. */
  private planOf(a: Account): string | undefined {
    return this.usesLogin(a) || this.loginIsInMain(a) ? this.mainLoginPlan : this.savedPlans[a.id];
  }

  /** After the account in use was linked to the login: new sessions move from its token to the login. */
  private async moveToLoginIfInUse(a: Account, reason: string): Promise<boolean> {
    const linked = this.store.get(a.id); // read again: the copy from before the link has no login mark
    if (!linked || linked.id !== this.currentId || !this.usesLogin(linked)) return false;
    return this.queued(() => this.useClaudeLogin(reason, linked));
  }

  /** Reads which account Claude Code's /login signs in to, when its global config changed since the last read. */
  private async refreshLoginInfo(): Promise<void> {
    const file = claudeConfigFile(this.claudeConfigDir(), os.homedir());
    let st: fs.Stats | undefined;
    try {
      st = await fs.promises.stat(file);
    } catch {
      /* no config: nobody signed in */
    }
    const stamp = st ? `${file}|${st.mtimeMs}|${st.size}` : `${file}|none`;
    if (stamp === this.loginInfoStamp) return;
    let info: LoginInfo | null | undefined = null;
    if (st) {
      try {
        info = parseLoginInfo(await fs.promises.readFile(file, 'utf8'));
      } catch {
        info = undefined;
      }
      if (info === undefined) return; // half-written or unreadable: read it again at the next tick
    }
    this.loginInfoStamp = stamp;
    if (JSON.stringify(info) === JSON.stringify(this.loginInfo)) return;
    this.loginInfo = info;
    this.render();
  }

  /**
   * Follows the account Claude Code's /login signs in to. When another Claude account signs in, the login's limit and
   * link belonged to the old one, so they are dropped. Then an account named with the login's email is linked on its own.
   */
  private async syncLoginAccount(): Promise<void> {
    const info = this.loginInfo;
    if (!info) return;
    const known = this.ctx.globalState.get<LoginInfo>(LOGIN_ACCOUNT_KEY);
    if (JSON.stringify(known) !== JSON.stringify(info)) await this.ctx.globalState.update(LOGIN_ACCOUNT_KEY, info);
    if (known && known.uuid !== info.uuid) {
      const linked = this.loginAccount();
      if (linked?.usageLogin?.uuid && linked.usageLogin.uuid === info.uuid) {
        // The linked account's saved login went into /login (moveLoginTo), which linked it and cleared the limit; Claude
        // Code's config names it only now. Unlinking it here would leave its login in /login with no account to use it.
        this.log.info(`Claude Code's config now names "${linked.label}", whose saved login is in /login.`);
        await this.autoLinkLogin();
        return;
      }
      await this.setLoginLimit(undefined);
      if (linked) await this.store.setLoginAccount(undefined);
      this.log.info(`Claude Code's login changed account: ${known.email ?? known.uuid} → ${info.email ?? info.uuid}.`);
      void vscode.window.showInformationMessage(
        `Claude Code's login is now ${info.email ?? 'another account'}.${linked ? ` "${linked.label}" is no longer linked to it.` : ''}`,
      );
    }
    await this.autoLinkLogin();
  }

  /**
   * Links the account named with the login's email, unless an account is linked already or the user unlinked it.
   * Without one, an account named with the login's name is offered instead: names are not unique (accounts of one
   * person share it), so that link waits for the user's yes, and each login and account pair is asked about once.
   */
  private async autoLinkLogin(): Promise<void> {
    const info = this.loginInfo;
    if (!info || this.loginAccount()) return;
    if (this.ctx.globalState.get<string>(NO_AUTO_LINK_KEY) === info.uuid) return;
    const list = this.store.list();
    const byEmail = accountForEmail(list, info.email);
    if (byEmail) {
      await this.linkLoginAccount(byEmail);
      this.log.info(`Linked "${byEmail.label}" to Claude Code's own login: same email.`);
      void vscode.window.showInformationMessage(
        `"${byEmail.label}" is linked to Claude Code's own login (/login): same email, so a usage limit on one counts for both.`,
      );
      return;
    }
    const byName = accountForName(list, [info.name, info.fullName]);
    if (!byName) return;
    const pair = `${info.uuid}|${byName.id}`;
    const asked = this.ctx.globalState.get<string[]>(NAME_LINK_ASKED_KEY) ?? [];
    if (asked.includes(pair)) return;
    await this.ctx.globalState.update(NAME_LINK_ASKED_KEY, [...asked, pair].slice(-50));
    const who = [info.name ?? info.fullName, info.email].filter(Boolean).join(', ');
    // Not awaited: the tick must not wait for the user.
    void vscode.window
      .showInformationMessage(
        `Claude Code's login signs in as ${who}. Is "${byName.label}" the same Claude account? Linked, a usage limit on one counts for both.`,
        'Link',
        'Not the Same',
      )
      .then(async (pick) => {
        if (pick !== 'Link') return;
        const now = this.store.get(byName.id);
        // The answer may come late: link only if nothing changed meanwhile.
        if (!now || this.loginAccount() || this.loginInfo?.uuid !== info.uuid) return;
        await this.linkLoginAccount(now);
        await this.ctx.globalState.update(NO_AUTO_LINK_KEY, undefined);
        this.log.info(`Linked "${now.label}" to Claude Code's own login: same name, confirmed.`);
        await this.moveToLoginIfInUse(now, `Linked "${now.label}" to Claude Code's login. `);
      });
  }

  /** Links the account to the login. Same account: a limit the login already hit holds for its token too. */
  private async linkLoginAccount(a: Account): Promise<void> {
    await this.store.setLoginAccount(a.id);
    const own = this.loginLimit();
    if (own && own.until > Date.now() && own.until > (a.limitedUntil ?? 0)) {
      await this.store.update(a.id, (x) => {
        x.limitedUntil = own.until;
        x.limitType = own.type ?? x.limitType;
      });
    }
  }

  private cfg() {
    return vscode.workspace.getConfiguration('claudeAccounts');
  }

  private autoSwitchOn(): boolean {
    return this.cfg().get<boolean>('autoSwitch', true);
  }

  private syncAutoSwitchContext(): void {
    void vscode.commands.executeCommand('setContext', AUTO_SWITCH_CONTEXT, this.autoSwitchOn());
  }

  /** Turns switching on usage limits on or off, where the setting is defined (workspace or user). */
  private async setAutoSwitch(on: boolean): Promise<void> {
    const inspect = this.cfg().inspect<boolean>('autoSwitch');
    const target = inspect?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
    await this.cfg().update('autoSwitch', on, target);
    if (inspect?.workspaceFolderValue !== undefined && inspect.workspaceFolderValue !== on) {
      void vscode.window.showWarningMessage('A folder setting for claudeAccounts.autoSwitch still overrides this choice.');
    }
    this.syncAutoSwitchContext();
    this.render();
    this.log.info(on ? 'Auto-switch on usage limits turned on.' : 'Auto-switch on usage limits turned off.');
  }

  /**
   * Sets the auto-switch thresholds given (see SwitchAt), each where its setting is defined (workspace or user); one
   * back at its default is taken out of the user settings rather than written there. The old single percent
   * (claudeAccounts.switchAtPercent) is taken out too, so it no longer stands in for a threshold: while it is set, both
   * thresholds are written as they are now. The configuration listener then redraws, and switches at once if the account
   * in use is past a new threshold.
   */
  private async setSwitchAt(next: Partial<SwitchAt>): Promise<void> {
    const cfg = this.cfg();
    const was = this.switchAt();
    const legacy = cfg.inspect<number>(SWITCH_AT_LEGACY);
    const legacySet = legacy?.globalValue !== undefined || legacy?.workspaceValue !== undefined;
    const keys = Object.keys(SWITCH_AT_SETTINGS) as (keyof SwitchAt)[];
    const at: SwitchAt = { ...was };
    for (const key of keys) {
      const v = next[key];
      if (typeof v === 'number' && Number.isFinite(v)) at[key] = Math.min(100, Math.max(1, Math.round(v)));
    }
    for (const key of keys) {
      if (at[key] === was[key] && !legacySet) continue;
      const name = SWITCH_AT_SETTINGS[key];
      const inspect = cfg.inspect<number>(name);
      const inWorkspace = inspect?.workspaceValue !== undefined;
      const value = !inWorkspace && at[key] === SWITCH_AT_DEFAULT[key] ? undefined : at[key];
      await cfg.update(name, value, inWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
      if (inspect?.workspaceFolderValue !== undefined && inspect.workspaceFolderValue !== at[key]) {
        void vscode.window.showWarningMessage(`A folder setting for claudeAccounts.${name} still overrides this choice.`);
      }
    }
    if (legacy?.globalValue !== undefined) await cfg.update(SWITCH_AT_LEGACY, undefined, vscode.ConfigurationTarget.Global);
    if (legacy?.workspaceValue !== undefined) await cfg.update(SWITCH_AT_LEGACY, undefined, vscode.ConfigurationTarget.Workspace);
    if (at.five_hour !== was.five_hour || at.seven_day !== was.seven_day) {
      const words = switchAtWords(at);
      this.log.info(`Auto-switch thresholds: switch at ${words ? `${words}, or at a usage limit` : 'a usage limit'}.`);
    }
  }

  /**
   * Auto-Switch Thresholds: with { five_hour, seven_day } (the view's thresholds popup) sets them; otherwise offers each
   * window's threshold to change, typed in, and Reset to the defaults.
   */
  private async cmdSwitchAt(arg?: unknown): Promise<void> {
    const a = (arg ?? {}) as Partial<Record<keyof SwitchAt, unknown>>;
    const keys = Object.keys(SWITCH_AT_SETTINGS) as (keyof SwitchAt)[];
    const given: Partial<SwitchAt> = {};
    for (const key of keys) {
      const v = a[key];
      if (typeof v === 'number' && Number.isFinite(v)) given[key] = v;
    }
    if (Object.keys(given).length) return this.setSwitchAt(given);
    const now = this.switchAt();
    const name: Record<keyof SwitchAt, string> = { five_hour: '5-hour usage', seven_day: 'Weekly usage' };
    const isDefault = keys.every((k) => now[k] === SWITCH_AT_DEFAULT[k]);
    type Item = vscode.QuickPickItem & { key?: keyof SwitchAt; reset?: boolean };
    const items: Item[] = keys.map((key) => ({ label: `${name[key]} reaches`, description: `${now[key]}%`, key }));
    if (!isDefault) {
      items.push(
        { label: '', kind: vscode.QuickPickItemKind.Separator },
        { label: '$(discard) Reset', description: `${switchAtShort(SWITCH_AT_DEFAULT)}`, reset: true },
      );
    }
    const picked = await vscode.window.showQuickPick(items, {
      title: 'Auto-Switch Thresholds',
      placeHolder: 'Switch to the next account when… (whichever comes first)',
    });
    if (!picked) return;
    if (picked.reset) return this.setSwitchAt({ ...SWITCH_AT_DEFAULT });
    const key = picked.key;
    if (!key) return;
    const typed = await vscode.window.showInputBox({
      title: `Auto-Switch Thresholds: ${name[key]}`,
      prompt: `Switch to the next account once the one in use has used this percent of its ${name[key].toLowerCase()}. 100 waits for the usage limit.`,
      value: String(now[key]),
      validateInput: (v) => (parseSwitchAt(v) === undefined ? 'A whole number from 1 to 100.' : undefined),
    });
    const p = typed === undefined ? undefined : parseSwitchAt(typed);
    if (p !== undefined) await this.setSwitchAt({ [key]: p });
  }

  private settingVars(): unknown {
    return vscode.workspace.getConfiguration(CLAUDE_SECTION).get<unknown>(ENV_KEY);
  }

  private settingToken(): string | undefined {
    return readTokenFromEnvVars(this.settingVars());
  }

  private async refreshCurrent(): Promise<void> {
    this.currentId = (await this.store.findByToken(this.settingToken()))?.id;
    this.render();
    this.syncTerminal();
  }

  /**
   * Gives VS Code's terminals the token new Claude sessions get, from the setting itself, so claude run there uses the
   * same account; none on Claude Code's own login, or with claudeAccounts.useInTerminals off.
   */
  private syncTerminal(): void {
    const token = this.cfg().get<boolean>('useInTerminals', true) ? this.settingToken() : undefined;
    const current = this.store.get(this.currentId ?? '');
    const label = current && token ? current.label : undefined;
    if (!this.terminal.set(token, label)) return;
    if (token) this.log.info(`New VS Code terminals use ${label ? `"${label}"` : 'the token in use'}. Open ones keep their account until relaunched.`);
    else this.log.info("VS Code terminals get no account token: claude there uses its own login.");
  }

  private render(): void {
    this.view.update();
    const s = this.viewState();
    if (s.usageLoading !== this.usageLoadingShown) {
      this.usageLoadingShown = s.usageLoading;
      void vscode.commands.executeCommand('setContext', USAGE_LOADING_CONTEXT, s.usageLoading);
    }
    const current = s.accounts.find((a) => a.id === s.currentId);
    if (s.accounts.length === 0) {
      this.status.hide();
      return;
    }
    if (s.switching) {
      const to = s.switching === SWITCHING_TO_LOGIN ? "Claude Code's login" : (s.accounts.find((a) => a.id === s.switching)?.label ?? 'another account');
      this.status.text = `$(loading~spin) Claude: switching to ${to}…`;
      this.status.tooltip = `Switching new Claude sessions to ${to}. Moving a saved login into /login takes a few seconds.`;
      this.status.backgroundColor = undefined;
      this.status.show();
      return;
    }
    const at = s.switchAt;
    const autoNote = s.autoSwitch
      ? `Auto-switch: on, at ${switchAtWords(at) ? `${switchAtWords(at)}, or at a usage limit` : 'a usage limit'}.`
      : 'Auto-switch on limit: OFF.';
    const autoMark = s.autoSwitch ? '' : ' $(sync-ignored)';
    const viaLogin = !current && s.using === 'login';
    if (!current && !viaLogin) {
      this.status.text = `$(pulse) Claude ?${autoMark}`;
      this.status.tooltip = `The token Claude Code uses is not in your list. Click to pick an account.\n${NO_REMOTE_CONTROL}\n${autoNote}`;
      this.status.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else {
      // On Claude Code's own login, the linked account is the same Claude account: its usage is the login's usage.
      const linked = viaLogin ? s.accounts.find((a) => a.login) : undefined;
      const shown = current ?? linked;
      const bad = current ? !isAvailable(current, s.now) : !!s.loginBlock;
      const entry = shown ? s.usage[shown.id] : undefined;
      // Usage of the account in use, like Codex's item: "Claude 38% 2h 10m". The tick re-renders every 30 s, which keeps the countdown current.
      const brief = briefUsage(liveWindows(entry, s.now), s.now);
      this.status.text = `${bad ? '$(warning)' : '$(pulse)'} Claude${viaLogin ? ' login' : ''}${brief ? ` ${brief.text}` : ''}${autoMark}`;
      this.status.backgroundColor =
        bad || (brief && brief.percent >= 90) ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
      const md = new vscode.MarkdownString(undefined, true);
      if (current) {
        md.appendMarkdown(`**Claude** · in use: **${current.label}**\n\n`);
      } else {
        const other = (x: string | undefined) => (x && x.toLowerCase() !== linked?.label.trim().toLowerCase() ? x : '');
        const who = [linked ? `same account as **${linked.label}**` : '', other(s.loginDisplayName), other(s.loginEmail)].filter(Boolean).join(', ');
        md.appendMarkdown(`**Claude** · in use: **Claude Code login**${who ? ` (${who})` : ''}. Remote Control works.\n\n`);
        if (s.loginSignedOut) md.appendMarkdown('Nobody is signed in to Claude Code: run `/login` in a Claude chat.\n\n');
        if (s.loginBlock) md.appendMarkdown(`Out of usage until ${formatTime(s.loginBlock.until, s.now)} (${limitLabel(s.loginBlock.type)}).\n\n`);
      }
      if (brief) {
        md.appendMarkdown(
          `${usageLabel(brief.key)}: ${Math.round(brief.percent)}% used${brief.left && brief.resetsAt ? `, resets ${formatTime(brief.resetsAt, s.now)} (in ${brief.left})` : ''}\n\n`,
        );
      }
      for (const a of s.accounts) {
        const usage = usageSummary(s.usage[a.id], s.now);
        md.appendMarkdown(`- ${a.id === s.currentId ? '**' + a.label + '**' : a.label}: ${describe(a, s)}${usage ? ` · ${usage}` : ''}\n`);
      }
      if (brief && shown && entry?.fetchedAt) md.appendMarkdown(`\nUsage of ${shown.label} as of ${formatTime(entry.fetchedAt, s.now)}.\n`);
      if (current) md.appendMarkdown(`\n${NO_REMOTE_CONTROL}\n`);
      md.appendMarkdown(`\n${autoNote}\n\nClick to pick another account.`);
      this.status.tooltip = md;
    }
    this.status.show();
  }

  private async onViewMessage(m: Exclude<ViewMessage, { type: 'ready' } | { type: 'command' } | { type: 'renameEnd' } | { type: 'switchAt' }>): Promise<void> {
    if (m.type === 'dismissSwitched') {
      await this.ctx.globalState.update(SWITCH_NOTE_KEY, undefined);
      this.render();
      return;
    }
    if (m.type === 'move') {
      await this.store.moveTo(m.id, m.to);
      return;
    }
    if (m.type === 'rename') {
      // Renamed where the name is shown in the view.
      const label = m.label.trim().slice(0, 100);
      if (!label || !this.store.get(m.id)) return;
      // The view refuses such a name already; this catches a list that changed meanwhile.
      const other = nameTakenBy(this.store.list(), label, m.id);
      if (other) {
        void vscode.window.showWarningMessage(`"${other.label}" already has this name. Each account needs its own name.`);
        this.render();
        return;
      }
      await this.store.update(m.id, (x) => (x.label = label));
      await this.autoLinkLogin();
      return;
    }
    if (m.type === 'telegram') {
      if (m.action === 'paste') {
        this.view.pasteToken((await vscode.env.clipboard.readText()).trim().slice(0, 200));
        return;
      }
      if (!TELEGRAM_ACTIONS.has(m.action)) return;
      try {
        await this.telegram.act(m.action as TelegramAction, { token: m.token, id: m.id });
      } catch (e) {
        this.log.error(`Telegram: ${(e as Error).message}`);
        void vscode.window.showErrorMessage(`Claude Accounts: ${(e as Error).message}`);
      }
      return;
    }
    const si = this.signIn;
    if (!si) return;
    if (m.action === 'cancel') si.run.cancel();
    else if (si.state.url && m.action === 'copy') await vscode.env.clipboard.writeText(si.state.url);
    else if (si.state.url && m.action === 'open') await vscode.env.openExternal(vscode.Uri.parse(si.state.url));
  }

  // ---------------------------------------------------------------- switching

  /** Writes the token into claudeCode.environmentVariables, which the Claude extension reads when it starts a session. */
  private async writeToken(token: string): Promise<void> {
    const claude = vscode.workspace.getConfiguration(CLAUDE_SECTION);
    const current = claude.inspect<unknown>(ENV_KEY)?.globalValue;
    await claude.update(ENV_KEY, withToken(current, token), vscode.ConfigurationTarget.Global);
  }

  /** Runs switches one at a time, so two error lines arriving together cannot race. */
  private queued<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.switchQueue.then(fn);
    this.switchQueue = run.catch(() => undefined);
    return run;
  }

  /**
   * Runs a switch, inside the switch queue, away from an account that ran out: a usage limit, a rejected token, an
   * account marked out of usage, or one blocked while another has usage again. Chats it stopped continue after the
   * switch in restartClaude mode (see restartWhenIdle). Other switches in that mode first reopen Claude's tabs.
   */
  private async forLimit<T>(run: () => Promise<T>): Promise<T> {
    this.limitSwitch = true;
    try {
      return await run();
    } finally {
      this.limitSwitch = false;
    }
  }

  /**
   * Shows a switch to `to` (an account id, or SWITCHING_TO_LOGIN) as loading in the view and the status bar while run
   * runs: moving a saved login into /login runs several claude commands, and takes seconds. Switches may overlap (one
   * waits in the queue while another runs), so the latest one still under way is shown.
   */
  private async showSwitching<T>(to: string, run: () => Promise<T>): Promise<T> {
    this.switchingTo.push(to);
    this.render();
    try {
      return await run();
    } finally {
      this.switchingTo.splice(this.switchingTo.lastIndexOf(to), 1);
      this.render();
    }
  }

  private switchTo(target: Account, reason: string): Promise<boolean> {
    return this.showSwitching(target.id, () => this.switchToNow(target, reason));
  }

  private async switchToNow(target: Account, reason: string): Promise<boolean> {
    // Switches wait in a queue, so read the account again: a switch that ran meanwhile may have linked it to /login and
    // moved its saved login there. The copy from before would try that move again, find its folder empty, and use the
    // token.
    const fresh = this.store.get(target.id);
    if (!fresh) return false;
    target = fresh;
    // The account /login signs in to: the login is the same Claude account, and Remote Control works on it, not on the token.
    if (this.usesLogin(target)) return this.useClaudeLogin(reason, target);
    // An account with a saved login: its login goes into /login, for Remote Control. Where that cannot be done, its token.
    const moved = await this.moveLoginTo(target, reason).catch((e: Error) => {
      this.log.error(`Moving the saved login of "${target.label}" failed: ${e.message}`);
      return undefined;
    });
    if (moved !== undefined) return moved;
    const token = await this.store.getToken(target.id);
    if (!token) {
      // Not awaited: this runs in the switch queue, which must not wait for the user.
      void vscode.window
        .showErrorMessage(
          hasToken(target)
            ? `No saved token for "${target.label}". Use "Update Token".`
            : target.usageLogin
              ? `"${target.label}" was not switched to: its saved login could not go into /login (the log says why), and it has no token to fall back on.`
              : `"${target.label}" has no token and no saved login. Choose "Sign in again" in its ⋯ menu.`,
          'Show Log',
        )
        .then((pick) => pick && this.log.show());
      return false;
    }
    const from = this.store.get(this.currentId ?? '');
    await this.watcher?.pinBeforeSwitch(this.currentId);
    await this.writeToken(token);
    this.currentId = target.id;
    await this.ctx.globalState.update(LAST_SWITCH_KEY, Date.now());
    await this.noteSwitch(!reason);
    this.log.info(`Switched account: ${from?.label ?? '(unknown)'} → ${target.label}${reason ? ` (${reason.trim()})` : ''}`);
    this.render();
    const usage = usageSummary(this.usageEntries()[target.id], Date.now());
    this.afterSwitch(
      `${reason}Now using "${target.label}"${usage ? ` (${usage})` : ''}. Chats already open keep the old account. ${NO_REMOTE_CONTROL}`,
      true,
    );
    return true;
  }

  /**
   * Takes the token out of claudeCode.environmentVariables, so new sessions use Claude Code's own login (/login).
   * A setup-token token only has the user:inference scope and cannot start Remote Control; the login can.
   * via: the account linked to the login, when the switch was to that account. moved: the login was just moved to via's
   * (see moveLoginTo), so this is a switch even when new sessions used the login already. Returns whether new sessions use
   * the login.
   */
  private useClaudeLogin(reason = '', via?: Account, moved = false): Promise<boolean> {
    return this.showSwitching(via?.id ?? this.loginAccount()?.id ?? SWITCHING_TO_LOGIN, () => this.useClaudeLoginNow(reason, via, moved));
  }

  private async useClaudeLoginNow(reason: string, via: Account | undefined, moved: boolean): Promise<boolean> {
    if (!this.settingToken() && !moved) {
      void vscode.window.showInformationMessage("New Claude sessions already use Claude Code's own login.");
      return true;
    }
    const from = this.store.get(this.currentId ?? '')?.label ?? (this.settingToken() ? '(unknown)' : "Claude Code's login");
    await this.watcher?.pinBeforeSwitch(this.currentId);
    const claude = vscode.workspace.getConfiguration(CLAUDE_SECTION);
    const rest = withoutToken(claude.inspect<unknown>(ENV_KEY)?.globalValue);
    if (this.settingToken()) await claude.update(ENV_KEY, rest.length ? rest : undefined, vscode.ConfigurationTarget.Global);
    if (this.settingToken()) {
      // writeToken only writes the user setting; a workspace or folder value replaces the whole list.
      await this.refreshCurrent();
      // Not awaited: this runs in the switch queue, which must not wait for the user.
      void vscode.window
        .showWarningMessage(
          "A workspace or folder setting still sets CLAUDE_CODE_OAUTH_TOKEN in claudeCode.environmentVariables. Remove it there to use Claude Code's own login.",
          'Open Workspace Settings',
        )
        .then((pick) => {
          if (pick) void vscode.commands.executeCommand('workbench.action.openWorkspaceSettingsFile');
        });
      return false;
    }
    this.currentId = undefined;
    await this.ctx.globalState.update(LAST_SWITCH_KEY, Date.now());
    await this.noteSwitch(!reason);
    const to = via ? `"${via.label}" through Claude Code's own login` : "Claude Code's own login";
    this.log.info(`Switched account: ${from} → ${to} (no token set)${reason ? ` (${reason.trim()})` : ''}`);
    this.render();
    const name = this.loginName();
    const email = this.loginInfo?.email;
    const block = this.loginBlock();
    this.afterSwitch(
      reason +
        (via
          ? `New Claude sessions now use "${via.label}" through Claude Code's own login${email && !sameName(email, via.label) ? ` (${email})` : ''}, not its token, so Remote Control works.`
          : `New Claude sessions now use Claude Code's own login${name ? ` (${name})` : ''}, so Remote Control works.`) +
        (block ? ` It is out of usage until ${formatTime(block.until, Date.now())}.` : '') +
        (this.loginInfo === null ? ' Nobody is signed in to Claude Code yet: run /login in a chat.' : ' If Claude asks you to sign in, run /login.') +
        ' Chats already open keep the old account.',
    );
    return true;
  }

  // ---------------------------------------------------------------- saved logins: Remote Control on any account

  /**
   * Uses an account through its saved login, so Remote Control works: the login in Claude Code's own config (/login) is
   * first moved into the folder of the account it belongs to, then the target's saved login is moved into /login, and new
   * sessions take /login (useClaudeLogin). A move signs the other side in from the login's refresh token, which spends it
   * (see moveLogin), so each login works in one place only. Nothing is moved when the target's login does not answer, or
   * when /login holds a login this extension could not put back (one it cannot read, or of an account not in the list).
   * If the second move fails, the first is undone. A login saved by 0.5.3 or 0.5.4, only to check usage, is not moved
   * until the user agrees (see loginCanMove). Undefined: the account is not used this way, and the caller uses its
   * token; true or false as useClaudeLogin.
   */
  private async moveLoginTo(target: Account, reason: string): Promise<boolean | undefined> {
    if (!target.usageLogin || !this.cfg().get<boolean>('switchLogins', true)) return undefined;
    if (this.loginIsInMain(target)) {
      // Moved there before, and unlinked since: /login is this account already, its folder is empty.
      if (!target.login) {
        await this.linkLoginAccount(target);
        this.log.info(`"${target.label}" is linked to Claude Code's login again: its saved login is there.`);
      }
      return this.useClaudeLogin(reason, this.store.get(target.id) ?? target, true);
    }
    if (!loginCanMove(target)) {
      this.log.info(`The saved login of "${target.label}" is kept for usage checks only: using its token. Its ⋯ menu can let it go into /login, for Remote Control.`);
      return undefined;
    }
    const work = this.ctx.globalStorageUri.fsPath;
    const mainDir = this.claudeConfigDir();
    const dir = this.usageLoginDir(target.id);
    if (!(await readStoredLogin(dir))) {
      this.log.info(`The saved login of "${target.label}" is not in a file Claude Code keeps here, so it cannot go into /login: using its token.`);
      return undefined;
    }
    if (!(await this.lockLoginMoves())) {
      this.log.info(`Another VS Code window is moving logins: "${target.label}" uses its token this time.`);
      return undefined;
    }
    this.movingLogins = true;
    const started = Date.now();
    try {
      // Only checks of the logins that move matter: the target's, and the one in /login (its owner's, or the linked account's).
      const before = await readStoredLogin(mainDir);
      await this.usageChecksDone([target.id, this.loginAccount()?.id, before ? this.loginOwner(before)?.id : undefined]);
      await this.holdLoginMoveLock();
      // The target's login must work before /login is touched: /usage there tells, and renews it if it is old. A reading
      // through it that worked lately tells as much, without the seconds /usage takes; should the login have stopped
      // working since, the move into /login fails and puts the login of /login back.
      if (!this.loginWorkedLately(target.id)) {
        const check = await fetchLoginUsage(dir, work);
        if (!check.ok && check.signedOut) {
          this.log.warn(`The saved login of "${target.label}" no longer works (${check.error}): using its token. Sign in again from its ⋯ menu.`);
          return undefined;
        }
      }
      const saved = await readStoredLogin(dir);
      if (!saved || !saved.scopes.includes(SESSIONS_SCOPE)) {
        this.log.info(`The saved login of "${target.label}" cannot start Remote Control: using its token.`);
        return undefined;
      }
      const main = await readStoredLogin(mainDir);
      let parked: Account | undefined;
      /** How the parked account was before, to put back if the move into /login fails. */
      let prevParked: { usageLogin: Account['usageLogin'] } | undefined;
      const owner = main ? this.loginOwner(main) : undefined;
      if (main && ((main.accountUuid && main.accountUuid === saved.accountUuid) || owner?.id === target.id)) {
        // /login is that account already (signed in twice): nothing to move.
      } else if (main) {
        parked = owner;
        if (!parked) {
          const who = this.loginInfo?.email ?? "Claude Code's login";
          this.log.warn(`/login holds ${who}, which is not an account in the list: it is not replaced, so "${target.label}" uses its token.`);
          void vscode.window.showWarningMessage(
            `To use "${target.label}" with Remote Control, its login would replace Claude Code's login (${who}), which is not in your list. Add that account, or choose "This is my /login account" on it, so its login is kept.`,
          );
          return undefined;
        }
        await this.moveLogin(main, mainDir, this.usageLoginDir(parked.id));
        const email = this.loginInfo?.email;
        // remote: the login came from /login, and goes back there when its account is switched to.
        await this.store.update(parked.id, (x) => (x.usageLogin = { email: x.usageLogin?.email ?? email, uuid: main.accountUuid, remote: true }));
        this.log.info(`Kept the login of "${parked.label}" from /login in its own folder.`);
        prevParked = { usageLogin: parked.usageLogin };
      } else if (this.loginInfo) {
        this.log.warn(`Claude Code keeps its login where this extension cannot read it (Credential Manager or Keychain), so it is not replaced: "${target.label}" uses its token.`);
        return undefined;
      }
      if (!main || parked) {
        try {
          await this.moveLogin(saved, dir, mainDir);
        } catch (e) {
          if (parked) {
            const parkedDir = this.usageLoginDir(parked.id);
            const back = await readStoredLogin(parkedDir);
            try {
              if (!back) throw new Error('its login is not readable in its folder');
              await this.moveLogin(back, parkedDir, mainDir);
              await fs.promises.rm(credentialsFile(parkedDir, os.homedir()), { force: true });
              const prev = prevParked;
              await this.store.update(parked.id, (x) => {
                if (prev?.usageLogin) x.usageLogin = prev.usageLogin;
                else delete x.usageLogin;
              });
              if (!prev?.usageLogin) await fs.promises.rm(parkedDir, { recursive: true, force: true }).catch(() => undefined);
              if (!this.loginAccount()) await this.store.setLoginAccount(parked.id);
              this.log.info(`Put the login of "${parked.label}" back into /login.`);
            } catch (e2) {
              this.log.error(`Could not put the login of "${parked.label}" back into /login: ${(e2 as Error).message}`);
              void vscode.window.showErrorMessage(`Claude Code's login could not be restored. Run /login in a Claude chat to sign in again.`);
            }
            this.loginInfoStamp = '';
            await this.refreshLoginInfo();
            await this.refreshMainLogin();
          }
          throw e;
        }
        // Spent: the login now works in /login only.
        await fs.promises.rm(credentialsFile(dir, os.homedir()), { force: true });
      }
      await this.store.update(target.id, (x) => (x.usageLogin = { email: x.usageLogin?.email, uuid: saved.accountUuid ?? x.usageLogin?.uuid, remote: true }));
      await this.store.setLoginAccount(target.id);
      await this.setLoginLimit(undefined); // the limit /login had was the other account's
      this.loginInfoStamp = '';
      await this.refreshLoginInfo();
      await this.refreshMainLogin();
      // Known already: syncLoginAccount must not report it as a login changed by hand, nor unlink the target.
      if (this.loginInfo) await this.ctx.globalState.update(LOGIN_ACCOUNT_KEY, this.loginInfo);
      if (this.loginInfo?.uuid && saved.accountUuid && this.loginInfo.uuid !== saved.accountUuid) {
        this.log.warn("Claude Code's config still names the previous account; Claude Code updates it when it reads the profile again.");
      }
      this.log.info(`Moved the saved login of "${target.label}" into /login${parked ? `, in place of "${parked.label}"` : ''}, in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
    } finally {
      this.movingLogins = false;
      await this.unlockLoginMoves();
    }
    return this.useClaudeLogin(reason, target, true);
  }

  /**
   * Signs toDir in from a login saved in fromDir (undefined: Claude Code's own config), and reads toDir back. Claude Code
   * trades the refresh token for a new login, so the one in fromDir stops working. If a Claude session renewed the login
   * in fromDir meanwhile, the token given was spent already: it tries once more with the login fromDir holds now.
   */
  private async moveLogin(login: StoredLogin, fromDir: string | undefined, toDir: string | undefined): Promise<void> {
    const work = this.ctx.globalStorageUri.fsPath;
    if (toDir) await fs.promises.mkdir(toDir, { recursive: true });
    let current = login;
    for (let attempt = 1; ; attempt++) {
      try {
        await this.holdLoginMoveLock();
        await signInWithRefreshToken(toDir, current, work);
        break;
      } catch (e) {
        const now = attempt === 1 ? await readStoredLogin(fromDir) : null;
        if (!now || now.refreshToken === current.refreshToken) throw e;
        current = now;
      }
    }
    const back = await readStoredLogin(toDir);
    if (!back) {
      // Claude Code signed in (it said so) but keeps the login elsewhere, for example in Credential Manager.
      this.log.warn(`Signed in ${toDir ? 'a saved-login folder' : '/login'}, but the login is not in a file this extension can read.`);
    } else if (current.accountUuid && back.accountUuid && back.accountUuid !== current.accountUuid) {
      throw new Error('the login read back is of another account');
    }
  }

  /**
   * The account a login in /login belongs to: the one saved with its Claude account id, else the one linked to /login,
   * else the one named with its email. Never one whose own saved login is of another Claude account.
   */
  private loginOwner(login: StoredLogin): Account | undefined {
    const list = this.store.list();
    const byId = login.accountUuid ? list.find((a) => a.usageLogin?.uuid === login.accountUuid) : undefined;
    if (byId) return byId;
    const info = this.loginInfo;
    if (!info || (login.accountUuid && info.uuid !== login.accountUuid)) return undefined;
    const fits = (a: Account | undefined) => (a && !(a.usageLogin?.uuid && login.accountUuid && a.usageLogin.uuid !== login.accountUuid) ? a : undefined);
    return fits(this.loginAccount()) ?? fits(accountForEmail(list, info.email));
  }

  /**
   * Takes the lock that keeps two VS Code windows from moving logins at once (a file in the storage all windows share).
   * A lock older than LOGIN_MOVE_LOCK_MS was left by a window that stopped: it is taken over. False: another window holds it.
   */
  private async lockLoginMoves(): Promise<boolean> {
    const file = this.loginMoveLockFile();
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    try {
      await fs.promises.writeFile(file, this.broadcast.id, { flag: 'wx' });
      return true;
    } catch {
      if (await this.loginMovesLocked()) return false;
      await fs.promises.writeFile(file, this.broadcast.id);
      return true;
    }
  }

  /** Keeps the lock from looking left behind: a move runs several `claude` commands, each of up to a minute. */
  private async holdLoginMoveLock(): Promise<void> {
    const now = new Date();
    await fs.promises.utimes(this.loginMoveLockFile(), now, now).catch(() => undefined);
  }

  /** Lets go of the lock, unless another window took it over meanwhile. */
  private async unlockLoginMoves(): Promise<void> {
    const file = this.loginMoveLockFile();
    const holder = await fs.promises.readFile(file, 'utf8').catch(() => undefined);
    if (holder === this.broadcast.id) await fs.promises.rm(file, { force: true }).catch(() => undefined);
  }

  /** Whether a window is moving logins now (see lockLoginMoves). */
  private async loginMovesLocked(): Promise<boolean> {
    try {
      return Date.now() - (await fs.promises.stat(this.loginMoveLockFile())).mtimeMs < LOGIN_MOVE_LOCK_MS;
    } catch {
      return false;
    }
  }

  private loginMoveLockFile(): string {
    return path.join(this.ctx.globalStorageUri.fsPath, 'login-move.lock');
  }

  /**
   * Waits, up to a minute and a half, for the usage checks of these accounts to finish: they may be renewing a login that
   * is about to move. Checks of other accounts touch neither login, and go on.
   */
  private async usageChecksDone(ids: Array<string | undefined>): Promise<void> {
    const busy = () => ids.some((id) => id !== undefined && this.usageChecking.has(id));
    for (let waited = 0; busy() && waited < 90_000; waited += 250) await new Promise((r) => setTimeout(r, 250));
  }

  /** Whether the account's usage was last read through a login, and that worked within LOGIN_TRUSTED_MS. */
  private loginWorkedLately(id: string): boolean {
    const e = this.usageEntries()[id];
    return e?.checkedWith === 'login' && !e.error && e.fetchedAt !== undefined && Date.now() - e.fetchedAt < LOGIN_TRUSTED_MS;
  }

  /**
   * What follows a switch, by claudeAccounts.afterSwitch. offerLogin: the switch went to an account token, so offer the login back.
   * restartExtensions (the default), restartClaude and reloadWindow restart this window's Claude sessions once they finish
   * their turn, saying nothing (see restartWhenIdle): the switch is in the log, and the status bar shows the new account.
   * Every switch is announced to the other windows, which follow their own afterSwitch (see onOtherWindowSwitched).
   */
  private afterSwitch(msg: string, offerLogin = false): void {
    const mode = this.afterSwitchMode();
    const limit = this.limitSwitch;
    const told = this.broadcast.announce(limit);
    if (RESTART_MODES.has(mode)) {
      // After the signal is written: the restart would cut the write short.
      void told.then(() => this.restartWhenIdle(limit, true));
      return;
    }
    if (mode !== 'notify') return;
    const actions = offerLogin ? ['New Chat', 'Reload Window', USE_LOGIN] : ['New Chat', 'Reload Window'];
    void vscode.window.showInformationMessage(msg, ...actions).then((pick) => {
      if (pick === USE_LOGIN) {
        void vscode.commands.executeCommand('claudeAccounts.useClaudeLogin');
      } else if (pick === 'New Chat') {
        vscode.commands.executeCommand('claude-vscode.newConversation').then(undefined, () => {
          void vscode.window.showWarningMessage('Could not open a new chat. Is the Claude Code extension installed?');
        });
      } else if (pick === 'Reload Window') {
        void vscode.commands.executeCommand('workbench.action.reloadWindow');
      }
    });
  }

  private afterSwitchMode(): string {
    return this.cfg().get<string>('afterSwitch', 'restartExtensions');
  }

  /**
   * Another window switched accounts. Its chats restart there; the ones here still hold the old token, so with a
   * restarting afterSwitch they restart here too, saying nothing. The other modes do nothing here: the window that
   * switched already showed its notification, and the status bar here follows the setting. Claude Code reads
   * claudeCode.environmentVariables from the user settings only, so a workspace value changes nothing.
   */
  private onOtherWindowSwitched(limit: boolean): void {
    if (!RESTART_MODES.has(this.afterSwitchMode())) return;
    this.log.info(limit ? 'Another window switched accounts, away from one that ran out.' : 'Another window switched accounts.');
    this.restartWhenIdle(limit, false);
  }

  /**
   * Restarts this window's Claude sessions, so they run on the token now in the setting. restartClaude closes and
   * reopens Claude Code's session tabs (reopenClaudeSessions), touching nothing else: restarting the extension host makes
   * every extension of the window start again, which stalls VS Code. Only after a switch away from an account that ran
   * out (limit, see forLimit), and only where a session of this window stopped on it within the hour, it restarts the
   * extension host instead, as restartExtensions does: Claude Code continues such a step only in sessions it restarts
   * itself (claudeCode.continueAfterReload), while a reopened tab waits for a message. It also restarts the extension
   * host when, the tabs reopened, a chat of this window still runs on the old account (chatsOnOldAccount): one in the
   * side bar is not a tab, and Claude Code offers no way to restart it but its own restart. Otherwise an account picked
   * by hand in restartClaude mode does not restart the extension host. The default, restartExtensions, always restarts
   * the extension host (Claude Code restores all its chats, including side-bar chats and unnamed tabs; the window,
   * editors and terminals stay). reloadWindow reloads the whole window.
   * It waits until no Claude session of this window is in the middle of a turn, so no answer is cut, and says nothing.
   * No restart loop: the error that caused a switch is older than lastSwitchAt, so it is ignored afterwards.
   */
  private restartWhenIdle(limit: boolean, here: boolean): void {
    // A restart already waiting runs on the latest token; one switch that ran out among them lets stopped chats continue.
    this.restartForLimit ||= limit;
    this.restartSince = Date.now();
    this.restartHere ||= here;
    // Queued already: name the newest account. A notice shown only in the status bar comes up as one, here.
    if (this.queuedNotice) this.showQueued();
    if (this.restartTimer !== undefined) return;
    const busy = new BusySessions(this.projectsDir());
    const owns = (cwd: string | undefined) => this.ownsCwd(cwd);
    let waiting = 0;
    // Set once restartClaude left chats on the old account (in the side bar): the next attempt restarts the extension host.
    let escalate = false;
    const attempt = async (): Promise<void> => {
      let mode = this.afterSwitchMode();
      if (!RESTART_MODES.has(mode)) {
        this.restartTimer = undefined;
        this.restartForLimit = false;
        this.closeQueued();
        this.log.info(`No restart: claudeAccounts.afterSwitch is now "${mode}".`);
        return;
      }
      const working = await busy.working(owns).catch(() => []);
      if (working.length) {
        if (!waiting++) {
          const names = working.map((f) => path.basename(f, '.jsonl')).join(', ');
          this.log.info(`Restart waits for ${working.length === 1 ? 'a Claude session' : `${working.length} Claude sessions`} of this window to finish its turn: ${names}`);
        }
        this.showQueued();
        this.restartTimer = setTimeout(() => void attempt(), RESTART_POLL_MS);
        return;
      }
      this.closeQueued();
      const limit = this.restartForLimit;
      this.restartForLimit = false;
      // The Telegram session runs in a terminal, which none of the modes restarts: it starts again on its own, in the same
      // chat, once a switch (not again when restarting Claude's tabs goes on to restart extensions). A window reload
      // closes it, so it comes back once the window is up.
      if (mode === 'reloadWindow') await this.telegram.markReopen();
      else if (!escalate) await this.telegram.restartOnNewAccount(limit).catch((e) => this.log.error(`Restarting the Telegram session failed: ${(e as Error).message}`));
      if (mode === 'restartClaude' && escalate) mode = 'restartExtensions';
      if (mode === 'restartClaude') {
        const stopped = limit ? await busy.stopped(owns).catch(() => []) : [];
        if (!stopped.length) {
          await this.reopenClaudeSessions(busy, owns);
          const left = await this.chatsOnOldAccount(this.restartSince);
          if (!left.length) {
            this.restartTimer = undefined;
            return;
          }
          const one = left.length === 1;
          this.log.info(
            `${one ? 'A Claude chat' : `${left.length} Claude chats`} of this window could not restart, in the side bar (claude process ${left.map((c) => c.pid).join(', ')}): restarting extensions, so Claude Code restarts ${one ? 'it' : 'them'} on the new account, Remote Control included.`,
          );
          // Reopening the tabs took a moment, and a turn may have started since: the next attempt waits for it.
          escalate = true;
          this.restartTimer = setTimeout(() => void attempt(), 0);
          return;
        }
        const names = stopped.map((f) => path.basename(f, '.jsonl')).join(', ');
        this.log.info(`${stopped.length === 1 ? 'A Claude session' : `${stopped.length} Claude sessions`} of this window stopped on the account that ran out: restarting extensions, so Claude Code continues ${stopped.length === 1 ? 'it' : 'them'}: ${names}`);
        mode = 'restartExtensions';
      }
      const reload = mode === 'reloadWindow';
      this.log.info(reload ? 'Reloading the window: Claude sessions restart on the new account.' : 'Restarting extensions: Claude sessions restart on the new account.');
      const reloadWindow = () => vscode.commands.executeCommand('workbench.action.reloadWindow');
      await (reload ? reloadWindow() : vscode.commands.executeCommand('workbench.action.restartExtensionHost').then(undefined, reloadWindow)).then(
        undefined,
        (e) => this.log.error(`Restart failed: ${String(e)}`),
      );
      // The command may return before this extension host goes away. Still here a while later: something refused the
      // restart. The next switch tries again.
      this.restartTimer = setTimeout(() => {
        this.restartTimer = undefined;
        this.log.warn('The restart did not happen. Claude chats already open keep the old account until they restart.');
      }, 15_000);
    };
    this.restartTimer = setTimeout(() => void attempt(), 0);
  }

  /**
   * Says that a switch is queued while the restart after it waits for Claude to finish its turn: the open chats move to the
   * new account then, while new ones use it already. A notification in the window where the switch was made, which goes
   * away when the restart starts; the status bar in the others. Called again, it names the newest account.
   */
  private showQueued(): void {
    const here = this.restartHere;
    const to = this.newChatsAccount();
    const message = here
      ? `Claude is still working. Open chats switch to ${to} once it finishes the current task; new chats use it already.`
      : `waiting for Claude to finish, then chats switch to ${to}`;
    if (this.queuedNotice && this.queuedNotice.here === here) {
      this.queuedNotice.report(message);
      return;
    }
    this.queuedNotice?.close(); // shown in the other place: it comes up again here
    let report: (m: string) => void = () => undefined;
    let close: () => void = () => undefined;
    const done = new Promise<void>((resolve) => (close = resolve));
    let last = message;
    this.queuedNotice = {
      here,
      report: (m: string) => {
        last = m;
        report(m);
      },
      close: () => close(),
    };
    void vscode.window.withProgress(
      { location: here ? vscode.ProgressLocation.Notification : vscode.ProgressLocation.Window, title: 'Switch queued' },
      (progress) => {
        report = (m) => progress.report({ message: m });
        report(last);
        return done;
      },
    );
  }

  /** Takes away the notice that a switch is queued (see showQueued). */
  private closeQueued(): void {
    this.queuedNotice?.close();
    this.queuedNotice = undefined;
    this.restartHere = false;
  }

  /** The account new Claude chats use, as the user knows it. */
  private newChatsAccount(): string {
    const a = this.store.get(this.currentId ?? '') ?? (this.settingToken() ? undefined : this.loginAccount());
    return a ? `"${a.label}"` : "Claude Code's own login";
  }

  /**
   * restartClaude: closes and reopens this window's Claude tabs, so they run on the new account, and nothing else. A
   * window with no Claude tab has nothing to restart: its next session starts on the new account. Sessions in the side
   * bar cannot be closed from outside Claude Code: they keep the old account until they restart. A reopened tab does not
   * continue a step that a usage limit stopped (Claude Code continues one only after an extension restart): it waits
   * for a message.
   */
  private async reopenClaudeSessions(busy: BusySessions, owns: (cwd: string | undefined) => boolean): Promise<void> {
    if (!(await canReopenClaudeTabs())) {
      this.log.info(
        'Claude Code\'s sessions are in the side bar, or it cannot reopen a closed session: open chats keep the old account until they restart. Start a new chat, or set claudeAccounts.afterSwitch to "restartExtensions".',
      );
      return;
    }
    const stopped = await busy.stopped(owns).catch(() => []);
    const n = await reopenClaudeTabs((m) => this.log.info(m)).catch((e) => {
      this.log.error(`Restarting Claude tabs failed: ${String(e)}`);
      return 0;
    });
    if (!n) {
      this.log.info('No Claude tab to restart in this window: new Claude sessions start on the new account.');
      return;
    }
    this.log.info(`Restarted ${n === 1 ? 'a Claude session' : `${n} Claude sessions`} on the new account, by reopening ${n === 1 ? 'its tab' : 'their tabs'}.`);
    if (stopped.length) {
      this.log.info(
        `${stopped.length === 1 ? 'A Claude session' : `${stopped.length} Claude sessions`} of this window stopped on the old account's limit: send ${stopped.length === 1 ? 'it' : 'them'} a message (for example "continue") to go on.`,
      );
    }
  }

  /**
   * The chats of this window still on an account older than since, Remote Control included: their claude processes,
   * which this extension host started before it. After restartClaude, the ones it could not restart: in the side bar,
   * not tabs.
   */
  private async chatsOnOldAccount(since: number): Promise<ChatProcess[]> {
    // The processes of the tabs just closed take a moment to end.
    await new Promise((r) => setTimeout(r, CLOSED_CHAT_EXIT_MS));
    return (await claudeChatsOf(process.pid)).filter((c) => c.startedAt < since);
  }

  /** Switches to the next available account (step -1: the previous one), or explains why there is none. */
  private async switchAway(reason: string, step: 1 | -1 = 1): Promise<boolean> {
    const now = Date.now();
    const list = this.store.list();
    // On Claude Code's own login, the linked account is the one in use: same Claude account, same limits.
    const next = pickNext(list, this.inUseId(), now, step);
    if (next) return this.switchTo(next, reason);

    if (now - this.lastNoneLeftWarn > NONE_LEFT_WARN_INTERVAL_MS || !reason) {
      this.lastNoneLeftWarn = now;
      const soonest = earliestReset(list, now);
      const tail = soonest ? ` "${soonest.label}" is back first, at ${formatTime(soonest.limitedUntil!, now)}.` : '';
      void vscode.window.showWarningMessage(`${reason}No other enabled account has usage left.${tail}`, 'Add Account').then((p) => {
        if (p) void vscode.commands.executeCommand('claudeAccounts.add');
      });
    }
    this.log.warn('No account left to switch to.');
    return false;
  }

  // ---------------------------------------------------------------- transcript events

  private projectsDir(): string {
    const custom = this.cfg().get<string>('projectsDir', '').trim();
    if (custom) return custom.replace(/^~(?=$|[\\/])/, os.homedir());
    return path.join(this.claudeConfigDir() || path.join(os.homedir(), '.claude'), 'projects');
  }

  /** CLAUDE_CONFIG_DIR as Claude sessions get it: from claudeCode.environmentVariables, else from VS Code's environment. */
  private claudeConfigDir(): string | undefined {
    return readEnvVar(this.settingVars(), 'CLAUDE_CONFIG_DIR') || process.env.CLAUDE_CONFIG_DIR || undefined;
  }

  private startWatcher(): void {
    this.watcher?.dispose();
    this.watcher = new TranscriptWatcher({
      dir: this.projectsDir(),
      log: (m) => this.log.info(m),
      currentAccount: () => this.currentId,
      onEvent: (ev, file) => void this.queued(() => this.onTranscriptEvent(ev, file)).catch((e) => this.log.error(String(e))),
      onBotCommand: (cmd, file) => void this.onBotCommand(cmd, file).catch((e) => this.log.error(String(e))),
    });
    this.watcher.start();
  }

  // ---------------------------------------------------------------- /switch, /next, /previous, /quota, /accounts on Telegram

  /** Telegram commands answered: a message queued while Claude was busy is in the transcript twice. */
  private readonly botCommandsSeen = new Set<string>();

  /**
   * Answers the commands sent to the Telegram bot that the extension handles (see BotCommand). The plugin hands them to the session like any message;
   * they are read in its transcript, so they work even when the account in use is out of usage and Claude cannot answer.
   */
  private async onBotCommand(cmd: BotCommand, file: string): Promise<void> {
    if (Date.now() - cmd.at > BOT_COMMAND_FRESH_MS) return;
    const key = `${cmd.chatId}:${cmd.messageId}`;
    if (this.botCommandsSeen.has(key) || !this.telegram.commandFor(file, cmd.userId)) return;
    this.botCommandsSeen.add(key);
    if (this.botCommandsSeen.size > 200) this.botCommandsSeen.delete(this.botCommandsSeen.values().next().value!);
    // A message that only looks like an account's button (a mark, then words that name no account) is Claude's.
    const list = this.store.list();
    if (cmd.button && !list.some((a) => a.label.trim().toLowerCase() === cmd.arg.toLowerCase())) return;
    this.log.info(`Telegram: ${cmd.button ? 'the button of' : `/${cmd.command}`}${cmd.arg ? ` ${cmd.arg}` : ''} from ${cmd.userId}.`);
    const answer: { text: string; keyboard?: ReplyKeyboard; run?: () => Promise<unknown> } =
      cmd.command === 'menu'
        ? { text: 'What do you want to do?' }
        : cmd.command === 'help'
          ? { text: BOT_HELP }
          : cmd.command === 'accounts'
            ? { text: this.accountsText(), keyboard: this.accountButtons() }
            : cmd.command === 'quota'
              ? { text: await this.quotaText() }
              : cmd.command === 'switch'
                ? this.botSwitch(cmd.arg)
                : this.botSwitch('', cmd.command === 'previous' ? -1 : 1);
    await this.telegram.say(cmd.chatId, answer.text, answer.keyboard);
    await answer.run?.();
  }

  /** A button for each account, marked in use, ready, out of usage or not usable, then Back. */
  private accountButtons(): ReplyKeyboard {
    const now = Date.now();
    const mark = (a: Account): AccountMark => (this.inUse(a.id) ? 'inUse' : !this.notReady(a, now) ? 'ready' : isLimited(a, now) ? 'limited' : 'off');
    return accountsKeyboard(this.store.list().map((a) => ({ label: a.label, mark: mark(a) })));
  }

  /** The accounts, numbered as /switch takes them, each with its state and usage. */
  private accountsText(): string {
    const now = Date.now();
    const list = this.store.list();
    if (!list.length) return 'No accounts yet. Add them in VS Code, under Claude Accounts.';
    const lines = list.map((a, i) => {
      const usage = usageSummary(this.usageEntries()[a.id], now);
      return `${i + 1}. ${a.label} · ${this.inUse(a.id) ? 'in use' : (this.notReady(a, now) ?? 'ready')}${usage ? ` · ${usage}` : ''}`;
    });
    return `Claude accounts:\n${lines.join('\n')}\n\nTap an account below to switch to it.`;
  }

  /** The usage of the account in use, read again first when the last reading is over a minute old. */
  private async quotaText(): Promise<string> {
    const id = this.inUseId();
    const a = id ? this.store.get(id) : undefined;
    if (!a) return 'The account in use is not in your list, so its usage is not known. Send /accounts to see the others.';
    if (Date.now() - (this.usageEntries()[a.id]?.fetchedAt ?? 0) > 60_000) await this.refreshUsage(false, a.id);
    const now = Date.now();
    const e = this.usageEntries()[a.id];
    const lines = [`${a.label} · in use`];
    for (const w of liveWindows(e, now)) {
      const reset = w.resetsAt !== undefined && w.resetsAt > now ? ` · resets in ${formatDuration(w.resetsAt - now)}` : '';
      lines.push(`${usageLabel(w.key)}: ${Math.round(w.percent)}% used${reset}`);
    }
    if (isLimited(a, now)) lines.push(`Out of usage until ${formatTime(a.limitedUntil!, now)} (${limitLabel(a.limitType)}).`);
    if (!e?.windows?.length) lines.push(e?.error ? `No usage reading: ${e.error}` : 'No usage reading yet.');
    else if (e.fetchedAt) lines.push(now - e.fetchedAt < 60_000 ? 'Checked just now.' : `Checked ${formatDuration(now - e.fetchedAt)} ago.`);
    return lines.join('\n');
  }

  /** Why an account cannot be switched to now, in a few words; undefined when it can. */
  private notReady(a: Account, now: number): string | undefined {
    if (!a.enabled) return 'turned off';
    if (isLimited(a, now)) return `out of usage until ${formatTime(a.limitedUntil!, now)}`;
    if (a.authFailedAt !== undefined && !this.usesLogin(a)) return 'token rejected';
    return isAvailable(a, now) || this.usesLogin(a) ? undefined : 'needs signing in again';
  }

  /**
   * What /switch, /next and /previous answer, and the switch to run once the answer is sent. arg: a number or name;
   * empty or "next" for the next ready account (step -1: the one before).
   */
  private botSwitch(arg: string, step: 1 | -1 = 1): { text: string; run?: () => Promise<unknown> } {
    const now = Date.now();
    const list = this.store.list();
    let target: Account | undefined;
    if (!arg || /^next$/i.test(arg)) {
      target = pickNext(list, this.inUseId(), now, step);
      if (!target) {
        const soonest = earliestReset(list, now);
        const back = soonest ? ` “${soonest.label}” is back first, at ${formatTime(soonest.limitedUntil!, now)}.` : '';
        return { text: `No other account has usage left.${back}` };
      }
    } else {
      const hits = accountsNamed(list, arg);
      if (hits.length > 1) return { text: `“${arg}” fits ${hits.length} accounts: ${hits.map((a) => a.label).join(', ')}. Send its number from /accounts.` };
      target = hits[0];
      if (!target) return { text: `No account is called “${arg}”. Send /accounts to see them.` };
      if (this.inUse(target.id)) return { text: `“${target.label}” is already in use.` };
      const why = this.notReady(target, now);
      if (why) return { text: `“${target.label}” is ${why}. Send /accounts to see the others.` };
    }
    const to = target;
    const usage = usageSummary(this.usageEntries()[to.id], now);
    return {
      text: `Switching to “${to.label}”${usage ? ` (${usage})` : ''}. Claude starts again on it, in this chat.`,
      run: () => this.queued(() => (this.inUse(to.id) ? Promise.resolve(true) : this.switchTo(to, 'Asked on Telegram. '))),
    };
  }

  /** Only the window that has the session's folder open reacts, so several windows do not switch at once. */
  private ownsCwd(cwd: string | undefined): boolean {
    const folders = vscode.workspace.workspaceFolders;
    if (!cwd || !folders?.length) return true;
    const norm = (p: string) => {
      const r = path.resolve(p);
      return process.platform === 'win32' ? r.toLowerCase() : r;
    };
    const c = norm(cwd);
    return folders.some((f) => {
      if (f.uri.scheme !== 'file') return false;
      const root = norm(f.uri.fsPath);
      return c === root || c.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
    });
  }

  private async onTranscriptEvent(ev: TranscriptEvent, file: string): Promise<void> {
    const now = Date.now();
    if (now - ev.timestamp > RECENT_EVENT_MS) return;
    if (!this.ownsCwd(ev.cwd)) return;

    const owner = this.watcher?.ownerOf(file) ?? { id: this.currentId, pinned: false };
    const lastSwitchAt = this.ctx.globalState.get<number>(LAST_SWITCH_KEY, 0);
    if (ev.timestamp < lastSwitchAt && !owner.pinned) {
      this.log.info(`Ignoring an error from ${new Date(ev.timestamp).toLocaleTimeString()}: it happened before the last switch.`);
      return;
    }
    const account = owner.id ? this.store.get(owner.id) : undefined;
    const isCurrent = owner.id === this.currentId;
    // A session with no account, while no token is set: it runs on Claude Code's own login.
    const loginSession = !owner.id && isCurrent && !this.settingToken();
    const linked = loginSession ? this.loginAccount() : undefined;
    const loginName = loginSession ? this.loginName() : undefined;
    const who = account ? `"${account.label}"` : loginSession ? `Claude Code's login${loginName ? ` (${loginName})` : ''}` : 'The active account';

    if (ev.kind === 'rate_limit') {
      const until = ev.resetsAt ?? now + this.cfg().get<number>('fallbackCooldownMinutes', 60) * 60_000;
      if (until <= now) return;
      // Same reset time already recorded on another account: an older session of that account. A login session is new
      // (older ones were pinned to their account at the switch); a matching account means the login is that same account.
      const twin = this.store.list().find((a) => a.limitedUntil === until && a.id !== owner.id);
      if (twin && !loginSession) {
        this.log.info(`Ignoring a limit error that matches "${twin.label}".`);
        return;
      }
      const label = limitLabel(ev.limitType, ev.text);
      this.log.warn(`${who} hit its ${label}, resets at ${formatTime(until, now)}. Source: ${path.basename(file)}`);
      const news = account ? account.limitedUntil !== until : !loginSession || this.loginLimit()?.until !== until;
      if (loginSession && news) {
        await this.setLoginLimit({ until, type: ev.limitType });
        // The linked account is the same Claude account: its token is out of usage too.
        if (linked) {
          await this.store.update(linked.id, (a) => {
            a.limitedUntil = until;
            a.limitType = ev.limitType ?? a.limitType;
          });
        }
      }
      if (account && news) {
        await this.store.update(account.id, (a) => {
          a.limitedUntil = until;
          a.limitType = ev.limitType ?? a.limitType;
        });
      }
      const reason = `${who} hit its ${label} (resets ${formatTime(until, now)}). `;
      if (isCurrent && this.autoSwitchOn()) {
        if (await this.forLimit(() => this.switchAway(reason))) {
          const from = account?.label ?? linked?.label ?? (loginSession ? "Claude Code's login" : 'The account in use');
          await this.noteAutoSwitch(from, 'limit', { window: ev.limitType, resetsAt: until, limit: label });
        }
      } else if (isCurrent && news) {
        // Several sessions report the same limit; say it once.
        void vscode.window.showWarningMessage(`${reason}Auto-switch is off.`, 'Switch Account', 'Turn On Auto-Switch').then((pick) => {
          // A switch for the limit, though asked for by hand: the chats it stopped continue on the next account.
          if (pick === 'Switch Account') void this.queued(() => this.forLimit(() => this.switchAway(''))).catch((e) => this.log.error(String(e)));
          else if (pick === 'Turn On Auto-Switch') void vscode.commands.executeCommand('claudeAccounts.enableAutoSwitch');
        });
      }
      return;
    }

    this.log.warn(`${who}: token rejected — ${ev.text}`);
    if (account && account.authFailedAt === undefined) {
      await this.store.update(account.id, (a) => {
        a.authFailedAt = now;
        a.authError = ev.text.slice(0, 200);
      });
    }
    if (isCurrent && this.cfg().get<boolean>('switchOnAuthError', true)) {
      await this.forLimit(() => this.switchAway(`${who}: token rejected. `));
    }
  }

  /**
   * Every 30 seconds, and when the window gets focus: clears limits that have reset (see restoreLimits), then switches
   * before the limit if the account in use is near it (see switchBeforeLimit). Only the focused window does this
   * (expired limits already show as available everywhere), so several open windows do not all announce it, and an
   * unfocused window cannot clear a limit before the focused one acts.
   */
  private async tick(): Promise<void> {
    await this.refreshLoginInfo();
    await this.refreshMainLogin();
    await this.refreshPlans();
    this.render();
    if (vscode.window.state.focused) void this.refreshUsage(false);
    if (this.ticking || !vscode.window.state.focused) return;
    this.ticking = true;
    try {
      await this.syncLoginAccount();
      await this.restoreLimits();
      await this.switchBeforeLimit();
      void this.askAboutOldLogins();
    } finally {
      this.ticking = false;
    }
  }

  /** Clears limits that have reset and, if the account in use is still blocked, moves to one that is back. */
  private async restoreLimits(): Promise<void> {
    const now = Date.now();
    const restored = this.store.list().filter((a) => a.limitedUntil !== undefined && a.limitedUntil <= now);
    const ownLimit = this.loginLimit();
    const loginRestored = ownLimit !== undefined && ownLimit.until <= now;
    if (!restored.length && !loginRestored) return;
    for (const a of restored) {
      await this.store.update(a.id, (x) => {
        delete x.limitedUntil;
        delete x.limitType;
      });
      this.log.info(`"${a.label}" has usage again.`);
    }
    if (loginRestored) await this.setLoginLimit(undefined);
    // The linked account may still be out of usage, for example on a weekly limit its token hit.
    const loginBack = loginRestored && !this.loginBlock(now);
    if (loginBack) this.log.info("Claude Code's login has usage again.");

    const current = this.store.get(this.currentId ?? '');
    // On Claude Code's own login, only its own limit or the linked account's blocks it.
    const blocked = current ? !isAvailable(current, now) : this.using() !== 'login' || !!this.loginBlock(now);
    let back = this.store.list().filter((a) => restored.some((r) => r.id === a.id) && isAvailable(a, now));
    // The login comes back as itself, with Remote Control; its linked account is the same account, so it is not offered
    // twice. On the login already, switching to the linked account would change nothing.
    if (loginBack || this.using() === 'login') back = back.filter((a) => !a.login);
    const names = [...(loginBack ? ["Claude Code's login"] : []), ...back.map((a) => `"${a.label}"`)];
    if (blocked && names.length && this.autoSwitchOn() && this.cfg().get<boolean>('switchBackWhenReset', true)) {
      // The account in use is still blocked: its stopped chats continue on the one that is back.
      if (loginBack) await this.queued(() => this.forLimit(() => this.useClaudeLogin("Claude Code's login has usage again. ")));
      else await this.queued(() => this.forLimit(() => this.switchTo(back[0], `"${back[0].label}" has usage again. `)));
    } else if (names.length) {
      void vscode.window.showInformationMessage(`${names.join(', ')} ${names.length > 1 ? 'have' : 'has'} usage again.`);
    }
  }

  /**
   * The auto-switch thresholds (see switchAtFrom): each window's own setting where it is set, else the old single
   * percent, else the defaults.
   */
  private switchAt(): SwitchAt {
    const cfg = this.cfg();
    const set = (name: string) => {
      const i = cfg.inspect<number>(name);
      return i?.workspaceFolderValue ?? i?.workspaceValue ?? i?.globalValue;
    };
    return switchAtFrom(set(SWITCH_AT_SETTINGS.five_hour), set(SWITCH_AT_SETTINGS.seven_day), cfg.get<number>(SWITCH_AT_LEGACY, 0));
  }

  /** The account whose usage new sessions spend: the one in use, or on Claude Code's own login the account linked to it. */
  private inUseId(): string | undefined {
    return this.currentId ?? (this.using() === 'login' ? this.loginAccount()?.id : undefined);
  }

  /**
   * After a switch. byHand: the user chose the account. Such a choice of an account already at an auto-switch threshold
   * is kept until the windows over it reset: a switch before the limit does not undo it, a usage limit still does. Any
   * other switch ends it. Every switch takes away the note of the automatic switch before it (see noteAutoSwitch).
   */
  private async noteSwitch(byHand: boolean): Promise<void> {
    await this.ctx.globalState.update(SWITCH_NOTE_KEY, undefined);
    const at = this.switchAt();
    const id = this.inUseId();
    const until = byHand && id ? overUntil(this.usageEntries()[id]?.windows, at, Date.now()) : undefined;
    await this.ctx.globalState.update(HAND_PICK_KEY, id && until !== undefined ? { id, until } : undefined);
    if (id && until !== undefined) {
      this.log.info(`"${this.store.get(id)?.label}" is past an auto-switch threshold already: kept, with no switch before the limit, until ${formatTime(until, Date.now())}.`);
    }
  }

  /**
   * After an automatic switch away from the account named from: the view says which account is in use now, and why,
   * until the note is dismissed or another switch is made. why: early, at the auto-switch threshold of a usage window;
   * limit, at a usage limit.
   */
  private async noteAutoSwitch(from: string, why: SwitchNote['why'], on: { window?: string; percent?: number; resetsAt?: number; limit?: string }): Promise<void> {
    const toId = this.inUseId();
    const to = (toId && this.store.get(toId)?.label) || "Claude Code's login";
    await this.ctx.globalState.update(SWITCH_NOTE_KEY, { from, to, why, ...on, at: Date.now(), toId });
    this.render();
  }

  /**
   * The note of the last automatic switch, while it still holds: none once another account is in use (a switch made
   * elsewhere), or once the window it was about has reset.
   */
  private switchNote(): SwitchNote | undefined {
    const n = this.ctx.globalState.get<SwitchNote & { toId?: string }>(SWITCH_NOTE_KEY);
    if (!n || typeof n.from !== 'string' || typeof n.to !== 'string' || typeof n.at !== 'number') return undefined;
    if (n.toId !== this.inUseId()) return undefined;
    if (n.resetsAt !== undefined && n.resetsAt <= Date.now()) return undefined;
    const { toId: _toId, ...note } = n;
    return note;
  }

  /**
   * Switches before the account in use runs out, at its auto-switch thresholds (claudeAccounts.switchAt5HourPercent and
   * switchAtWeeklyPercent), from the usage readings at hand: to the next account in list order whose recent reading is
   * under them (see pickBeforeLimit). Only in the focused window, with auto-switch on, not within BEFORE_LIMIT_GAP_MS of
   * the last switch, and not away from an account picked by hand while it was past a threshold already (see noteSwitch).
   * The transcript watcher still switches on a usage limit, which a reading up to 10 minutes old can miss.
   */
  private async switchBeforeLimit(): Promise<void> {
    if (!this.autoSwitchOn() || !vscode.window.state.focused) return;
    await this.queued(async () => {
      const at = this.switchAt();
      const now = Date.now();
      const from = this.inUseId();
      if (!this.autoSwitchOn() || !from) return;
      if (now - this.ctx.globalState.get<number>(LAST_SWITCH_KEY, 0) < BEFORE_LIMIT_GAP_MS) return;
      const kept = this.ctx.globalState.get<{ id?: unknown; until?: unknown }>(HAND_PICK_KEY);
      if (kept?.id === from && typeof kept.until === 'number' && kept.until > now) return;
      const entries = this.usageEntries();
      const over = overWindow(entries[from]?.windows, at, now);
      if (!over) {
        this.beforeLimitNote = '';
        return;
      }
      const label = this.store.get(from)?.label;
      const who = this.currentId ? `"${label}"` : "Claude Code's login";
      const p = at[over.key as keyof SwitchAt];
      const reason = `${who} used ${Math.round(over.percent)}% of its ${usageLabel(over.key).toLowerCase()} usage (switch at ${p}%). `;
      const next = pickBeforeLimit(this.store.list(), from, entries, at, now, BEFORE_LIMIT_MAX_AGE_MS);
      if (next) {
        this.beforeLimitNote = '';
        if (await this.switchTo(next, reason)) {
          await this.noteAutoSwitch(label ?? "Claude Code's login", 'early', { window: over.key, percent: over.percent, resetsAt: over.resetsAt });
        }
        return;
      }
      const note = `${from}:${over.key}:${over.resetsAt ?? ''}`;
      if (note !== this.beforeLimitNote) {
        this.beforeLimitNote = note;
        this.log.info(`${reason}No other account has a recent reading under its thresholds: staying until the usage limit.`);
      }
    });
  }

  // ---------------------------------------------------------------- usage

  private usageEntries(): Record<string, UsageEntry> {
    return this.ctx.globalState.get<Record<string, UsageEntry>>(USAGE_KEY) ?? {};
  }

  /**
   * Reads each account's usage through Claude Code (see readUsage), up to USAGE_PARALLEL accounts at once, so the refresh
   * button updates them all together. Without force only readings older than USAGE_TTL_MS are renewed; force checks every
   * account. With onlyId, only that account is checked (the refresh button on its row). Neither checks an account sooner
   * than throttle.ts allows (nextCheckAt): repeated clicks cannot wear out the usage endpoint or the quota. An account
   * already queued or being checked is skipped.
   */
  private async refreshUsage(force: boolean, onlyId?: string): Promise<void> {
    const now = Date.now();
    const entries = this.usageEntries();
    const asked = this.store.list().filter((a) => !this.usageChecking.has(a.id) && (onlyId === undefined || a.id === onlyId));
    const due = asked.filter((a) => {
      const e = entries[a.id];
      if (now < nextCheckAt(e, this.usageVia(a))) return false;
      return force || onlyId !== undefined || !e?.checkedAt || now - e.checkedAt > USAGE_TTL_MS;
    });
    if (!due.length) {
      // Asked for, but every account waits (after failed checks, or too soon after the last one): say when it can be read.
      const next = Math.min(...asked.map((a) => nextCheckAt(entries[a.id], this.usageVia(a))));
      if ((force || onlyId !== undefined) && next > now) {
        vscode.window.setStatusBarMessage(`$(clock) Claude usage can be checked again at ${formatTime(next, now)}.`, 5000);
      }
      return;
    }
    for (const a of due) this.usageChecking.add(a.id);
    this.render();
    const check = async (a: Account) => {
      const r = await this.readUsage(a);
      if (!r) return;
      // From here to the update call nothing awaits, so checks finishing together cannot overwrite each other's entries.
      const at = Date.now();
      const all = this.usageEntries();
      const prev = all[a.id] ?? {};
      const record = afterCheck(prev, r.via, at, r.ok, r.ok ? undefined : r.retryAt);
      all[a.id] = r.ok
        ? { windows: r.windows, fetchedAt: at, ...record }
        : { windows: prev.windows, fetchedAt: prev.fetchedAt, error: r.error, ...record };
      if (!r.ok) this.log.info(`Usage of "${a.label}": ${r.error}. Next try ${formatTime(record.retryAt!, at)}.`);
      const ids = new Set(this.store.list().map((x) => x.id));
      for (const id of Object.keys(all)) if (!ids.has(id)) delete all[id];
      this.usageChecking.delete(a.id);
      await this.ctx.globalState.update(USAGE_KEY, all);
      this.render();
    };
    const queue = [...due];
    const worker = async () => {
      for (let a = queue.shift(); a; a = queue.shift()) {
        try {
          await check(a);
        } catch (e) {
          this.log.error(`Usage of "${a.label}": ${(e as Error).message}`);
        } finally {
          this.usageChecking.delete(a.id);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(USAGE_PARALLEL, queue.length) }, worker));
    this.render();
    this.findSameAccounts();
    void this.switchBeforeLimit(); // with the new readings
  }

  /**
   * One account's usage. Where a login of the account exists, Claude Code's /usage reads it without spending quota:
   * Claude Code's own login for the account linked to it (first: a saved login moved into /login is there, its folder
   * is empty), or the account's own saved login (see cmdUsageSignIn). Otherwise, or when that login is gone, one Haiku
   * request with its token (fetchUsage). Undefined without a token to fall back on, or while logins move.
   * via: how it was read, which decides how soon it may be read again (throttle.ts).
   */
  private async readUsage(a: Account): Promise<(UsageResult & { via: UsageVia }) | undefined> {
    if (this.movingLogins || (await this.loginMovesLocked())) return undefined;
    const work = this.ctx.globalStorageUri.fsPath;
    // Its saved login in /login, linked or not: its own folder is empty, and reading it there would drop the login.
    if (this.usesLogin(a) || this.loginIsInMain(a)) {
      const r = await fetchLoginUsage(this.claudeConfigDir(), work);
      if (r.ok || !r.signedOut) return { ...r, via: 'login' };
    } else if (a.usageLogin) {
      const dir = this.usageLoginDir(a.id);
      const r = await fetchLoginUsage(dir, work);
      if (r.ok || !r.signedOut) return { ...r, via: 'login' };
      // Only a login Claude Code says is gone is dropped, not one that failed to answer once.
      const status = await loginStatus(dir, work).catch(() => undefined);
      if (status?.loggedIn !== false) return { ok: false, error: r.error, via: 'login' };
      // Signed out, expired or revoked: its token reads the usage again, and the user may sign in again.
      const withToken = hasToken(a);
      this.log.warn(
        `The saved login of "${a.label}" no longer works (${r.error}). ` +
          (withToken ? 'Its usage is read with its token again.' : 'It has no token: it cannot be used until it is signed in to again.'),
      );
      await this.store.update(a.id, (x) => delete x.usageLogin);
      void fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      void vscode.window
        .showWarningMessage(
          withToken
            ? `The saved login of "${a.label}" no longer works, so checking its usage spends a little of its quota again.`
            : `The saved login of "${a.label}" no longer works, and it has no token: sign in to it again to use it.`,
          'Sign In Again',
        )
        .then((pick) => {
          if (pick) void vscode.commands.executeCommand('claudeAccounts.usageSignIn', { id: a.id });
        });
    }
    const token = await this.store.getToken(a.id);
    return token ? { ...(await fetchUsage(token, work)), via: 'token' } : undefined;
  }

  /** How readUsage will read this account's usage: with /usage where it has a login, else with its token. */
  private usageVia(a: Account): UsageVia {
    return a.usageLogin || this.usesLogin(a) ? 'login' : 'token';
  }

  /** The Claude Code config folder (CLAUDE_CONFIG_DIR) that holds an account's usage login. */
  private usageLoginDir(id: string): string {
    return path.join(this.ctx.globalStorageUri.fsPath, 'usage-logins', id);
  }

  /**
   * Signs an account's saved login out and deletes its folder. Errors are logged, not thrown: the account goes on without
   * it. A login moved into /login is not signed out: the folder holds nothing that works, and signing it out could reach
   * the login /login uses now.
   */
  private async dropUsageLogin(a: Account): Promise<void> {
    const dir = this.usageLoginDir(a.id);
    try {
      if (!this.loginIsInMain(a)) await logout(dir, this.ctx.globalStorageUri.fsPath);
    } catch (e) {
      this.log.warn(`Usage sign-in of "${a.label}": ${(e as Error).message}`);
    }
    await fs.promises.rm(dir, { recursive: true, force: true }).catch((e) => this.log.warn(`Could not delete ${dir}: ${(e as Error).message}`));
  }

  /**
   * Looks for two accounts whose latest readings look like one Claude account's (sameQuota): two tokens of one account,
   * for example one added twice. Claude Code cannot say which account a token belongs to, so this asks before merging:
   * one pair at a time, each pair once a session, and never again a pair the user said differs.
   */
  private findSameAccounts(): void {
    if (this.sameAsking) return;
    const entries = this.usageEntries();
    const list = this.store.list();
    const notSame = this.ctx.globalState.get<string[]>(NOT_SAME_KEY) ?? [];
    const now = Date.now();
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        // The account added first keeps its row; the later one is merged into it.
        const [keep, drop] = (list[j].addedAt ?? 0) < (list[i].addedAt ?? 0) ? [list[j], list[i]] : [list[i], list[j]];
        const pair = [keep.id, drop.id].sort().join('|');
        if (notSame.includes(pair) || this.sameAsked.has(pair)) continue;
        if (!sameQuota(entries[keep.id], entries[drop.id], now)) continue;
        this.sameAsked.add(pair);
        this.askMerge(keep, drop, pair);
        return;
      }
    }
  }

  private askMerge(keep: Account, drop: Account, pair: string): void {
    this.sameAsking = true;
    this.log.info(`"${drop.label}" and "${keep.label}" report the same usage and reset times: probably one Claude account.`);
    // Not awaited: it runs after a usage check, which must not wait for the user.
    void vscode.window
      .showWarningMessage(
        `"${drop.label}" looks like the same Claude account as "${keep.label}": both report the same usage and reset times. ` +
          `Merge them? "${keep.label}" keeps its name and place and takes the token of "${drop.label}", which is removed.`,
        'Merge',
        'Not the Same',
      )
      .then(async (pick) => {
        this.sameAsking = false;
        if (pick === 'Merge') {
          await this.queued(() => this.mergeAccounts(keep.id, drop.id));
        } else if (pick === 'Not the Same') {
          const notSame = this.ctx.globalState.get<string[]>(NOT_SAME_KEY) ?? [];
          await this.ctx.globalState.update(NOT_SAME_KEY, [...notSame, pair].slice(-50));
        }
        this.findSameAccounts(); // another pair may be waiting
      });
  }

  /**
   * Merges two entries of one Claude account: keep takes drop's token (the newer one, or the one in use) and the limits of
   * both, since they share one quota; drop is removed. Runs in the switch queue: it may write the token setting.
   */
  private async mergeAccounts(keepId: string, dropId: string): Promise<void> {
    // The answer may come late: both must still be there.
    const keep = this.store.get(keepId);
    const drop = this.store.get(dropId);
    if (!keep || !drop) return;
    // An account added with a login only has no token to give.
    const token = await this.store.getToken(drop.id);
    const keepInUse = this.currentId === keep.id;
    if (token) await this.store.setToken(keep.id, token);
    // Keep takes drop's saved login when it has none: for one added with a login only, that login is how it is used.
    let tookLogin = false;
    if (drop.usageLogin && !keep.usageLogin) {
      try {
        const keepDir = this.usageLoginDir(keep.id);
        await fs.promises.rm(keepDir, { recursive: true, force: true });
        await fs.promises.rename(this.usageLoginDir(drop.id), keepDir).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== 'ENOENT') throw e; // no folder: its login is in /login now
        });
        tookLogin = true;
      } catch (e) {
        this.log.warn(`Could not keep the saved login of "${drop.label}" for "${keep.label}": ${(e as Error).message}`);
      }
    }
    await this.store.update(keep.id, (x) => {
      if (tookLogin) x.usageLogin = drop.usageLogin;
      if ((drop.limitedUntil ?? 0) > (x.limitedUntil ?? 0)) {
        x.limitedUntil = drop.limitedUntil;
        x.limitType = drop.limitType;
      }
      // The token's rejection goes with the token.
      if (drop.authFailedAt !== undefined) {
        x.authFailedAt = drop.authFailedAt;
        x.authError = drop.authError;
      }
    });
    if (drop.login && !keep.login) await this.store.setLoginAccount(keep.id);
    await this.store.remove(drop.id);
    // Its saved login lives in a folder named after it; keep has one already, or can sign in itself.
    if (drop.usageLogin && !tookLogin) await this.dropUsageLogin(drop);
    // The setting held keep's old token: new sessions get the token keep has now (the same Claude account).
    if (keepInUse && token) await this.writeToken(token);
    this.watcher?.reassign(drop.id, keep.id);
    const usage = this.usageEntries();
    delete usage[drop.id];
    await this.ctx.globalState.update(USAGE_KEY, usage);
    await this.refreshCurrent();
    this.log.info(`Merged "${drop.label}" into "${keep.label}": one Claude account.`);
    void vscode.window.showInformationMessage(`Merged "${drop.label}" into "${keep.label}".`);
  }

  // ---------------------------------------------------------------- commands

  private registerCommands(): void {
    const reg = (id: string, fn: (arg?: unknown) => unknown) =>
      this.disposables.push(
        vscode.commands.registerCommand(id, async (arg?: unknown) => {
          try {
            await fn(arg);
          } catch (e) {
            this.log.error(`${id}: ${(e as Error).message}`);
            void vscode.window.showErrorMessage(`Claude Accounts: ${(e as Error).message}`);
          }
        }),
      );

    reg('claudeAccounts.add', (arg) => this.cmdAdd(chosenSource(arg) ?? ['openBrowser', 'copyLink', 'paste']));
    reg('claudeAccounts.signIn', () => this.cmdAdd(['openBrowser', 'copyLink']));
    reg('claudeAccounts.addWithToken', () => this.cmdAdd(['paste']));
    reg('claudeAccounts.enableAutoSwitch', () => this.setAutoSwitch(true));
    reg('claudeAccounts.disableAutoSwitch', () => this.setAutoSwitch(false));
    reg('claudeAccounts.setSwitchThresholds', (arg) => this.cmdSwitchAt(arg));
    reg('claudeAccounts.importCurrent', () => this.cmdImportCurrent());
    reg('claudeAccounts.pick', () => this.cmdPick());
    reg('claudeAccounts.setCurrent', async (arg) => {
      const a = await this.resolve(arg, 'Pick the account to use');
      if (a) await this.useAccount(a);
    });
    reg('claudeAccounts.useClaudeLogin', () => this.showSwitching(this.loginAccount()?.id ?? SWITCHING_TO_LOGIN, () => this.queued(() => this.useClaudeLogin())));
    reg('claudeAccounts.toggleLoginAccount', (arg) => this.cmdToggleLoginAccount(arg));
    reg('claudeAccounts.switchNext', () => this.queued(() => this.switchAway('')));
    reg('claudeAccounts.switchPrevious', () => this.queued(() => this.switchAway('', -1)));
    reg('claudeAccounts.markLimitedAndSwitch', () => this.cmdMarkLimited());
    reg('claudeAccounts.enable', async (arg) => {
      const a = await this.resolve(arg, 'Pick the account to enable', (x) => !x.enabled);
      if (a) await this.store.update(a.id, (x) => (x.enabled = true));
    });
    reg('claudeAccounts.disable', (arg) => this.cmdDisable(arg));
    reg('claudeAccounts.rename', (arg) => this.cmdRename(arg));
    reg('claudeAccounts.updateToken', (arg) => this.cmdUpdateToken(arg));
    reg('claudeAccounts.clearStatus', async (arg) => {
      const a = await this.resolve(arg, 'Pick the account to clear');
      if (!a) return;
      await this.store.update(a.id, (x) => {
        delete x.limitedUntil;
        delete x.limitType;
        delete x.authFailedAt;
        delete x.authError;
      });
    });
    reg('claudeAccounts.moveUp', async (arg) => {
      const a = await this.resolve(arg, 'Pick the account to move up');
      if (a) await this.store.move(a.id, -1);
    });
    reg('claudeAccounts.moveDown', async (arg) => {
      const a = await this.resolve(arg, 'Pick the account to move down');
      if (a) await this.store.move(a.id, 1);
    });
    reg('claudeAccounts.remove', (arg) => this.cmdRemove(arg));
    reg('claudeAccounts.runSetupToken', () => this.cmdRunSetupToken());
    reg('claudeAccounts.showLog', () => this.log.show());
    // The spinner shown in the view's title bar while usage checks run: nothing to do until they finish.
    reg('claudeAccounts.checkingUsage', () => undefined);
    reg('claudeAccounts.usageSignIn', (arg) => this.cmdUsageSignIn(arg));
    reg('claudeAccounts.usageSignOut', (arg) => this.cmdUsageSignOut(arg));
    reg('claudeAccounts.loginForRemote', (arg) => this.cmdLoginForRemote(arg));
    reg('claudeAccounts.telegram', () => this.telegram.menu());
    reg('claudeAccounts.telegramConnect', () => this.telegram.connect());
    reg('claudeAccounts.telegramOpen', () => this.telegram.open());
    reg('claudeAccounts.telegramStop', () => this.telegram.stop());
    reg('claudeAccounts.telegramAllow', () => this.telegram.allowSomeone());
    reg('claudeAccounts.telegramDisconnect', () => this.telegram.disconnect());
    // From an account row the webview passes { id }: check only that account. From the title bar or the palette: all of them.
    reg('claudeAccounts.refreshUsage', (arg) => {
      const id = (arg as { id?: unknown } | undefined)?.id;
      return this.refreshUsage(true, typeof id === 'string' ? id : undefined);
    });
  }

  /** The account the side bar passed ({ id }), or one picked from a list when the command comes from the palette. */
  private async resolve(arg: unknown, placeHolder: string, filter?: (a: Account) => boolean): Promise<Account | undefined> {
    if (arg && typeof arg === 'object' && typeof (arg as { id?: unknown }).id === 'string') return this.store.get((arg as { id: string }).id);
    const s = this.viewState();
    const list = s.accounts.filter(filter ?? (() => true));
    if (!list.length) {
      void vscode.window.showInformationMessage('No matching account.');
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      list.map((a) => ({ label: a.label, description: describe(a, s), account: a })),
      { placeHolder },
    );
    return picked?.account;
  }

  private async askToken(title: string): Promise<string | undefined> {
    const raw = await vscode.window.showInputBox({
      title,
      prompt: 'Paste a token made with `claude setup-token` (it starts with sk-ant-oat01-)',
      password: true,
      ignoreFocusOut: true,
      validateInput: (v) => {
        const t = normalizeToken(v);
        return !t || isPlausibleToken(t) ? null : 'A token looks like sk-ant-…';
      },
    });
    const token = raw ? normalizeToken(raw) : '';
    return isPlausibleToken(token) ? token : undefined;
  }

  /** Asks for an account's name, refusing one another account has. exceptId: the account being renamed. */
  private askLabel(title: string, value: string, exceptId?: string, prompt = 'Display name, for example the account email'): Thenable<string | undefined> {
    return vscode.window
      .showInputBox({
        title,
        prompt,
        value,
        ignoreFocusOut: true,
        validateInput: (v) => {
          if (!v.trim()) return 'Enter a name';
          const other = nameTakenBy(this.store.list(), v, exceptId);
          return other ? `"${other.label}" already has this name` : null;
        },
      })
      .then((v) => v?.trim() || undefined);
  }

  /**
   * The name offered for a new account: the /login email, when no account has that name and none is linked to the
   * login, so the account just added may be that one. Named so, it is linked to the login on its own.
   */
  private suggestedName(exceptId?: string): string | undefined {
    const email = this.loginInfo?.email;
    if (!email) return undefined;
    const others = this.store.list().filter((a) => a.id !== exceptId);
    return others.some((a) => a.login) || nameTakenBy(others, email) ? undefined : email;
  }

  /** Asks how to get the token (or sign in) when there is more than one way. */
  private async chooseTokenSource(
    title: string,
    sources: TokenSource[],
    placeHolder = 'How do you want to get the token?',
  ): Promise<TokenSource | undefined> {
    if (sources.length === 1) return sources[0];
    type Item = vscode.QuickPickItem & { source: TokenSource };
    const all: Item[] = [
      {
        label: '$(link-external) Sign in with the default browser',
        detail: 'When your browser is signed in to the account you want, or to no account.',
        source: 'openBrowser',
      },
      {
        label: '$(copy) Copy the sign-in link',
        detail: 'When your browser is signed in to another account: paste the link into a private window or another browser profile.',
        source: 'copyLink',
      },
      { label: '$(key) Paste a token', detail: 'A token made with claude setup-token (sk-ant-oat01-…).', source: 'paste' },
    ];
    const picked = await vscode.window.showQuickPick(
      all.filter((i) => sources.includes(i.source)),
      { title, placeHolder, ignoreFocusOut: true },
    );
    return picked?.source;
  }

  private async tokenFrom(source: TokenSource, title: string): Promise<string | undefined> {
    return source === 'paste' ? this.askToken(title) : this.signInWithBrowser(title, source === 'openBrowser');
  }

  private setSignInState(state: SignInState): void {
    if (!this.signIn) return;
    this.signIn.state = state;
    this.render();
  }

  /**
   * Runs `claude setup-token` out of sight, hands its sign-in link to the browser (or the clipboard),
   * and returns the token it prints once the user has signed in.
   */
  private signInWithBrowser(title: string, openBrowser: boolean, hint?: string): Promise<string | undefined> {
    return this.browserSignIn(
      title,
      openBrowser,
      'claude setup-token',
      () => {
        const run = new SetupTokenRun(this.ctx.globalStorageUri.fsPath, SIGN_IN_TIMEOUT_MS);
        return { run, result: run.token };
      },
      hint,
    );
  }

  /**
   * One sign-in in the browser, shown in a notification and in the Accounts view: start begins the claude command,
   * whose sign-in link goes to the browser (or the clipboard). Resolves with the command's result, or undefined when the
   * sign-in was cancelled or failed (the user is told). Only one sign-in runs at a time. hint: what to do on the sign-in
   * page, shown in the view in place of the usual words.
   */
  private async browserSignIn<T>(
    title: string,
    openBrowser: boolean,
    program: string,
    start: () => { run: SignInRun; result: Promise<T> },
    hint?: string,
  ): Promise<T | undefined> {
    if (this.signIn) {
      void vscode.window.showInformationMessage('Another sign-in is still running. Finish or cancel it first.');
      return undefined;
    }
    const { run, result } = start();
    this.signIn = { run, state: { title, stage: 'starting', hint } };
    this.render();
    try {
      return await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title, cancellable: true },
        async (progress, cancel) => {
          cancel.onCancellationRequested(() => run.cancel());
          progress.report({ message: `starting ${program}…` });
          run.url.then(
            async (url) => {
              this.log.info(`Sign-in link: ${url}`);
              this.setSignInState({ title, stage: 'waiting', url, hint });
              progress.report({ message: await this.handOverLink(url, openBrowser) });
            },
            () => undefined,
          );
          const value = await result;
          this.log.info(`Browser sign-in (${program}) succeeded.`);
          return value;
        },
      );
    } catch (e) {
      if (e instanceof SignInCancelled) {
        this.log.info(`Browser sign-in (${program}) cancelled.`);
        return undefined;
      }
      // Before the message, which stays until it is closed: the view must not show a sign-in that has ended.
      this.endSignIn(run);
      const screen = e instanceof SignInFailed ? e.screen : '';
      this.log.error(`Browser sign-in (${program}) failed: ${(e as Error).message}`);
      if (screen) this.log.info(`${program} screen:\n${screen}`);
      const detail = lastErrorLine(screen);
      const setupToken = program === 'claude setup-token';
      const pick = await vscode.window.showErrorMessage(
        `Sign-in failed: ${(e as Error).message}${detail ? ` (${detail})` : ''}`,
        ...(setupToken ? ['Run in Terminal', 'Show Log'] : ['Show Log']),
      );
      if (pick === 'Run in Terminal') await vscode.commands.executeCommand('claudeAccounts.runSetupToken');
      else if (pick === 'Show Log') this.log.show();
      return undefined;
    } finally {
      this.endSignIn(run);
    }
  }

  /** Clears the sign-in shown in the view, if it is still this run's: another may have started since. */
  private endSignIn(run: SignInRun): void {
    if (this.signIn?.run !== run) return;
    this.signIn = undefined;
    this.render();
  }

  /** Opens the sign-in link in the default browser or puts it on the clipboard, and says what to do next. */
  private async handOverLink(url: string, openBrowser: boolean): Promise<string> {
    if (openBrowser && (await vscode.env.openExternal(vscode.Uri.parse(url)))) {
      return 'the sign-in page is open in your browser. Sign in to the right account, then click Authorize.';
    }
    await vscode.env.clipboard.writeText(url);
    return openBrowser
      ? 'could not open a browser, so the sign-in link was copied. Paste it into a browser, sign in, then click Authorize.'
      : 'sign-in link copied. Paste it into a private window or another browser profile, sign in, then click Authorize.';
  }

  private async cmdAdd(sources: TokenSource[]): Promise<void> {
    const title = 'Add Claude Account';
    const source = await this.chooseTokenSource(title, sources);
    if (!source) return;
    if (source !== 'paste') return this.addWithLogin(title, source === 'openBrowser');
    const token = await this.askToken(title);
    if (!token) return;
    const existing = await this.store.findByToken(token);
    if (existing) {
      void vscode.window.showInformationMessage(`This token is already in the list as "${existing.label}".`);
      return;
    }
    const fallback = freeDefaultName(this.store.list());
    // With the Accounts view open, the new account shows in the list and is named there, like a rename.
    const inView = this.view.visible;
    let label = fallback;
    if (!inView) {
      const suggested = this.suggestedName();
      const typed = await this.askLabel(
        'Name the account (for example its email)',
        suggested ?? fallback,
        undefined,
        suggested ? 'Suggested: your /login email. Keep it only if you signed in to that account.' : undefined,
      );
      // The pasted token is still on the clipboard.
      if (!typed) return;
      label = typed;
    }
    const account = await this.store.add(label, token);
    await this.refreshCurrent();
    const naming = inView ? this.nameInView(account.id, this.suggestedName(account.id)) : undefined;
    const named = naming ? await naming : undefined;
    await this.afterAdd(account.id, !!named);
  }

  /**
   * Adds an account with one browser sign-in: `claude auth login`, in a Claude Code config folder of the account's own.
   * That login says which account it is (email and id), which a setup-token token cannot, and it is how the account is
   * used: switching to it moves the login into /login (moveLoginTo), so Remote Control works and its usage is read with
   * /usage for free. Where the login cannot be moved (Claude Code keeps it in the Keychain or Credential Manager, or
   * claudeAccounts.switchLogins is off), a setup-token sign-in follows, for a token to switch with.
   */
  private async addWithLogin(title: string, openBrowser: boolean): Promise<void> {
    const id = crypto.randomUUID();
    const dir = this.usageLoginDir(id);
    const login = await this.loginInto(dir, title, openBrowser);
    if (!login) return;
    const who = login.email ?? 'this account';
    // Already in the list with its login: the same Claude account.
    const same = login.uuid ? this.store.list().find((a) => a.usageLogin?.uuid === login.uuid) : undefined;
    if (same) {
      await this.discardLogin(dir);
      void vscode.window.showInformationMessage(`${who} is already in the list as "${same.label}".`);
      return;
    }
    // In the list without a saved login (a token only, or a login that stopped working): the account named with its
    // email, or linked to /login when /login is this account.
    const noLogin = this.store.list().filter((a) => !a.usageLogin);
    const inLogin = this.loginUuid();
    const owner =
      (login.email ? accountForEmail(noLogin, login.email) : undefined) ??
      (login.uuid && login.uuid === inLogin ? noLogin.find((a) => a.login) : undefined);
    if (owner) {
      const pick = await this.confirm(
        `"${owner.label}" is ${who}. Save this login on it?`,
        hasToken(owner)
          ? `"${owner.label}" uses a token. With this login, switching to it moves the login into /login, so Remote Control works, and its usage is checked for free.`
          : `"${owner.label}" has no working login now. This one takes its place.`,
        [{ label: `$(check) Save the login on "${owner.label}"` }],
      );
      if (!pick || !this.store.get(owner.id)) {
        await this.discardLogin(dir);
        return;
      }
      const ownerDir = this.usageLoginDir(owner.id);
      try {
        await fs.promises.rm(ownerDir, { recursive: true, force: true });
        await fs.promises.rename(dir, ownerDir);
      } catch (e) {
        this.log.error(`Could not save the login on "${owner.label}": ${(e as Error).message}`);
        void vscode.window.showErrorMessage(`Could not save the login on "${owner.label}". Choose "Save a login for Remote Control" in its ⋯ menu.`);
        await this.discardLogin(dir);
        return;
      }
      await this.store.update(owner.id, (x) => (x.usageLogin = { email: login.email, uuid: login.uuid, remote: true }));
      this.log.info(`Saved a login of "${owner.label}": ${who}.`);
      void vscode.window.showInformationMessage(`"${owner.label}" has a saved login now.`);
      await this.refreshUsage(true, owner.id);
      return;
    }
    let token: string | undefined;
    if (!login.movable || !this.cfg().get<boolean>('switchLogins', true)) {
      this.log.info(`The login of ${who} cannot go into /login here: getting a token for it with claude setup-token.`);
      token = await this.signInWithBrowser(
        `Get a Token for ${who}`,
        openBrowser,
        `${openBrowser ? 'Sign in to the same account again' : 'Paste the link where you just signed in'}, then click Authorize. ` +
          'Claude Code keeps logins where this extension cannot move them, so switching to the account needs a token.',
      );
      const other = token ? await this.store.findByToken(token) : undefined;
      if (!token || other) {
        await this.discardLogin(dir);
        if (other) void vscode.window.showInformationMessage(`This token is already in the list as "${other.label}".`);
        return;
      }
    }
    const takenBy = login.email ? nameTakenBy(this.store.list(), login.email) : undefined;
    const suggested = login.email && !takenBy ? login.email : undefined;
    const account = await this.store.add(suggested ?? freeDefaultName(this.store.list()), token, { id, usageLogin: { email: login.email, uuid: login.uuid, remote: true } });
    this.log.info(`Added "${account.label}": ${who}, ${token ? 'with a token and a saved login' : 'through its saved login'}.`);
    await this.refreshCurrent();
    const naming = this.nameInView(account.id, suggested);
    let named = naming ? await naming : undefined;
    if (!naming) {
      const typed = await this.askLabel(
        'Name the account',
        account.label,
        account.id,
        suggested ? 'Its email, from its login.' : takenBy ? `Its email, ${login.email}, is the name of "${takenBy.label}".` : undefined,
      );
      if (typed && typed !== account.label) {
        await this.store.update(account.id, (x) => (x.label = typed));
        named = typed;
      }
    }
    await this.afterAdd(account.id, !!naming && !!named);
  }

  /**
   * What follows adding an account: linking it to /login when it is named with the login's email (unless the rename
   * message did that already: namedInView), reading every account's usage, and offering to use it.
   */
  private async afterAdd(id: string, namedInView: boolean): Promise<void> {
    if (!namedInView) await this.autoLinkLogin();
    // Read every account's usage together, so a token of an account already in the list shows up (findSameAccounts).
    void this.refreshUsage(true);
    const account = this.store.get(id);
    if (!account) return;
    if (this.inUse(id)) {
      void vscode.window.showInformationMessage(`Added "${account.label}". It is the account in use.`);
      return;
    }
    const how = hasToken(account)
      ? account.usageLogin
        ? ' It has a token and a saved login: its usage is checked for free.'
        : ''
      : ' Switching to it moves its login into /login, so Remote Control works, and its usage is checked for free.';
    const pick = await vscode.window.showInformationMessage(`Added "${account.label}".${how}`, 'Use Now');
    if (pick) await this.useAccount(this.store.get(id) ?? account);
  }

  /** Shows the new account in the view and lets the user name it there, offering suggested. Undefined when the view is not open. */
  private nameInView(id: string, suggested?: string): Promise<string | undefined> | undefined {
    this.render();
    if (!this.view.visible) return undefined;
    return Promise.resolve(vscode.commands.executeCommand(`${AccountsView.id}.focus`)).then(() => this.view.askName(id, suggested));
  }

  private async cmdImportCurrent(): Promise<void> {
    const token = this.settingToken();
    if (!token) {
      void vscode.window.showWarningMessage('claudeCode.environmentVariables has no CLAUDE_CODE_OAUTH_TOKEN. Use "Add Account" instead.');
      return;
    }
    const existing = await this.store.findByToken(token);
    if (existing) {
      void vscode.window.showInformationMessage(`The token in use is already in the list as "${existing.label}".`);
      return;
    }
    const label = await this.askLabel('Name the account in use', freeDefaultName(this.store.list()));
    if (!label) return;
    await this.store.add(label, token);
    await this.refreshCurrent();
    await this.autoLinkLogin();
  }

  private async cmdPick(): Promise<void> {
    const s = this.viewState();
    type Item = vscode.QuickPickItem & { account?: Account; action?: string };
    const items: Item[] = s.accounts.map((a) => ({
      label: `${a.id === s.currentId ? '$(pass-filled)' : !a.enabled ? '$(circle-slash)' : isLimited(a, s.now) ? '$(watch)' : '$(account)'} ${a.label}`,
      description: [describe(a, s), usageSummary(s.usage[a.id], s.now)].filter(Boolean).join(' · '),
      account: a,
    }));
    const linked = s.accounts.find((a) => a.login);
    items.push({
      label: `${s.using === 'login' ? '$(pass-filled)' : s.loginBlock ? '$(watch)' : '$(remote)'} Claude Code login`,
      description: [
        s.using === 'login' ? 'active' : linked ? `same account as "${linked.label}"` : '',
        ...[s.loginDisplayName, s.loginEmail].filter((x) => x && x.toLowerCase() !== linked?.label.trim().toLowerCase()),
        !linked && !s.loginDisplayName && !s.loginEmail ? 'your /login account' : '',
        s.loginSignedOut ? 'nobody signed in' : '',
        s.loginBlock ? `${limitLabel(s.loginBlock.type)} · resets ${formatTime(s.loginBlock.until, s.now)}` : 'Remote Control works',
      ]
        .filter(Boolean)
        .join(' · '),
      action: 'claudeAccounts.useClaudeLogin',
    });
    items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
    items.push({ label: '$(add) Add Account…', action: 'claudeAccounts.add' });
    items.push(
      s.autoSwitch
        ? { label: '$(sync-ignored) Turn Off Auto-Switch on Limit', description: 'on now', action: 'claudeAccounts.disableAutoSwitch' }
        : { label: '$(sync) Turn On Auto-Switch on Limit', description: 'off now', action: 'claudeAccounts.enableAutoSwitch' },
    );
    if (s.autoSwitch) {
      const at = s.switchAt;
      items.push({ label: '$(dashboard) Auto-Switch Thresholds…', description: switchAtShort(at), action: 'claudeAccounts.setSwitchThresholds' });
    }
    const picked = await vscode.window.showQuickPick(items, { title: 'Claude Accounts', placeHolder: 'Pick the account to use' });
    if (!picked) return;
    if (picked.action) await vscode.commands.executeCommand(picked.action);
    else if (picked.account) await this.useAccount(picked.account);
  }

  /**
   * A confirmation in the middle of the window: a modal dialog whose message asks the question and whose detail says why.
   * Its buttons show neither icons nor descriptions, so the icons are dropped and the descriptions join the detail.
   * The dialog adds Cancel; Cancel and Escape return undefined.
   */
  private async confirm(title: string, why: string, choices: Choice[]): Promise<Choice | undefined> {
    const plain = (label: string) => label.replace(/\$\([\w-]+\)\s*/g, '').trim();
    const labels = choices.map((c) => plain(c.label));
    const notes = choices.filter((c) => c.description).map((c) => `${plain(c.label)}: ${c.description}`);
    const detail = [why, ...notes].filter(Boolean).join('\n');
    const picked = await vscode.window.showWarningMessage(title, { modal: true, detail }, ...labels);
    return picked === undefined ? undefined : choices[labels.indexOf(picked)];
  }

  /** "ready · 5-hour 12% · Weekly 3%": what an account offered as an alternative has left. */
  private readyNote(a: Account, now: number): string {
    const usage = usageSummary(this.usageEntries()[a.id], now);
    return usage ? `ready · ${usage}` : 'ready';
  }

  /**
   * Whether new sessions use this account now: its token, or Claude Code's login when it is the /login account. Checked
   * again when a queued switch runs: asked twice while a switch was running, the second one has nothing to do.
   */
  private inUse(id: string): boolean {
    const a = this.store.get(id);
    return !!a && (a.id === this.currentId || (this.usesLogin(a) && this.using() === 'login'));
  }

  /** A switch the user asked for. When the account is disabled, out of usage or rejected, asks first and offers a ready account instead. */
  private async useAccount(a: Account): Promise<void> {
    const now = Date.now();
    if (a.id === this.currentId) {
      void vscode.window.showInformationMessage(`"${a.label}" is already in use.`);
      return;
    }
    const viaLogin = this.usesLogin(a);
    if (viaLogin && this.using() === 'login') {
      void vscode.window.showInformationMessage(`"${a.label}" is already in use, through Claude Code's own login.`);
      return;
    }
    const limited = isLimited(a, now);
    // Through the login, its token is not used: Claude Code rejecting the token says nothing about the login.
    const rejected = a.authFailedAt !== undefined && !viaLogin;
    if (a.enabled && !limited && !rejected) {
      await this.showSwitching(a.id, () => this.queued(() => (this.inUse(a.id) ? Promise.resolve(true) : this.switchTo(a, ''))));
      return;
    }

    const why: string[] = [];
    const risk: string[] = [];
    if (!a.enabled) {
      why.push('Disabled');
      risk.push('enables it');
    }
    if (limited) {
      const until = a.limitedUntil!;
      why.push(`Out of usage until ${formatTime(until, now)} · ${formatDuration(until - now)} left · ${limitLabel(a.limitType)}`);
      risk.push(`requests fail until ${formatTime(until, now)}`);
    }
    if (rejected) {
      why.push('Claude Code rejected its token');
      risk.push('Claude Code may reject it again');
    }
    const use: Choice = {
      label: limited || rejected ? `$(warning) Use "${a.label}" anyway` : `$(check) Enable and use "${a.label}"`,
      description: risk.join('; '),
      run: async () => {
        if (!a.enabled || rejected) {
          await this.store.update(a.id, (x) => {
            x.enabled = true;
            delete x.authFailedAt;
            delete x.authError;
          });
        }
        await this.showSwitching(a.id, () => this.queued(() => this.switchTo(a, '')));
      },
    };
    const choices: Choice[] = [];
    const other = limited || rejected ? this.store.list().find((x) => x.id !== a.id && x.id !== this.currentId && isAvailable(x, now)) : undefined;
    if (other) {
      choices.push({
        label: `$(arrow-swap) Use "${other.label}" instead`,
        description: this.readyNote(other, now),
        run: () => this.queued(() => this.switchTo(other, '')),
      });
    }
    choices.push(use);
    if (rejected) choices.push({ label: `$(key) Update the token of "${a.label}"…`, run: () => this.cmdUpdateToken({ id: a.id }) });

    const picked = await this.confirm(`Use "${a.label}"?`, why.join(' · '), choices);
    await picked?.run?.();
  }

  private async cmdMarkLimited(): Promise<void> {
    const current = this.store.get(this.currentId ?? '');
    const until = Date.now() + this.cfg().get<number>('fallbackCooldownMinutes', 60) * 60_000;
    if (!current && this.using() === 'login') {
      await this.setLoginLimit({ until });
      const linked = this.loginAccount();
      if (linked) {
        await this.store.update(linked.id, (a) => {
          a.limitedUntil = until;
          delete a.limitType;
        });
      }
      await this.queued(() => this.forLimit(() => this.switchAway(`Marked Claude Code's login out of usage until ${formatTime(until, Date.now())}. `)));
      return;
    }
    if (!current) {
      void vscode.window.showWarningMessage('No account from the list is in use.');
      return;
    }
    await this.store.update(current.id, (a) => {
      a.limitedUntil = until;
      delete a.limitType;
    });
    await this.queued(() => this.forLimit(() => this.switchAway(`Marked "${current.label}" out of usage until ${formatTime(until, Date.now())}. `)));
  }

  /**
   * Links an account to Claude Code's own login (/login), or unlinks it. Linked, they are the same Claude account:
   * a usage limit on one counts for both, and switching away from the login skips that account.
   */
  private async cmdToggleLoginAccount(arg: unknown): Promise<void> {
    const a = await this.resolve(arg, "Pick the account Claude Code's own login (/login) signs in to (the linked one to unlink it)");
    if (!a) return;
    const info = this.loginInfo;
    if (a.login) {
      await this.store.setLoginAccount(undefined);
      // Do not link an account named with the login's email again on its own.
      if (info) await this.ctx.globalState.update(NO_AUTO_LINK_KEY, info.uuid);
      void vscode.window.showInformationMessage(`"${a.label}" is no longer linked to Claude Code's login.`);
      return;
    }
    // The login signs in to one Claude account whatever the link says, and Use on the linked account switches to the
    // login. So unless the account is named with the login's email, say who the login is before linking.
    const who = [info?.name ?? info?.fullName, info?.email].filter(Boolean).join(', ');
    if (info && who && !(info.email && sameName(info.email, a.label))) {
      const ok = await this.confirm(
        `Is "${a.label}" the account Claude Code's login signs in to?`,
        `Claude Code's login (/login) signs in as ${who}. Link only that same Claude account: Use on "${a.label}" will then switch to the login, ` +
          `and a usage limit on one counts for both.\nTo use another account through the login, run /login in a Claude chat and sign in to it.`,
        [{ label: `$(link) Link "${a.label}"` }],
      );
      if (!ok) return;
    }
    await this.linkLoginAccount(a);
    await this.ctx.globalState.update(NO_AUTO_LINK_KEY, undefined);
    this.log.info(`Linked "${a.label}" to Claude Code's own login.`);
    // Its token was in use: the login is the same account, and only the login can start Remote Control.
    if (await this.moveToLoginIfInUse(a, `Linked "${a.label}" to Claude Code's login: a usage limit on one now counts for both. `)) return;
    void vscode.window.showInformationMessage(`"${a.label}" is linked to Claude Code's own login (/login): a usage limit on one now counts for both.`);
  }

  private async cmdDisable(arg: unknown): Promise<void> {
    const a = await this.resolve(arg, 'Pick the account to disable', (x) => x.enabled);
    if (!a) return;
    await this.store.update(a.id, (x) => (x.enabled = false));
    if (a.id === this.currentId) {
      const pick = await vscode.window.showInformationMessage(`"${a.label}" is disabled but still in use.`, 'Switch Account');
      if (pick) await this.queued(() => this.switchAway(''));
    }
  }

  private async cmdRename(arg: unknown): Promise<void> {
    const a = await this.resolve(arg, 'Pick the account to rename');
    if (!a) return;
    // Edit the name where it is shown when the Accounts view is open (a view that is not loaded would miss the message).
    if (this.view.visible) {
      await vscode.commands.executeCommand(`${AccountsView.id}.focus`);
      if (this.view.startRename(a.id)) return;
    }
    const label = await this.askLabel(`Rename "${a.label}"`, a.label, a.id);
    if (!label) return;
    await this.store.update(a.id, (x) => (x.label = label));
    await this.autoLinkLogin();
  }

  private async cmdUpdateToken(arg: unknown): Promise<void> {
    const a = await this.resolve(arg, 'Pick the account to update');
    if (!a) return;
    const title = `${hasToken(a) ? 'New Token' : 'A Token'} for "${a.label}"`;
    const source = await this.chooseTokenSource(title, ['openBrowser', 'copyLink', 'paste']);
    if (!source) return;
    const token = await this.tokenFrom(source, title);
    if (!token) return;
    const other = await this.store.findByToken(token);
    if (other && other.id !== a.id) {
      void vscode.window.showWarningMessage(`This token belongs to "${other.label}".`);
      return;
    }
    const wasCurrent = a.id === this.currentId;
    await this.store.setToken(a.id, token);
    if (wasCurrent) await this.writeToken(token);
    await this.refreshCurrent();
    void vscode.window.showInformationMessage(`${hasToken(a) ? 'Updated the token of' : 'Gave a token to'} "${a.label}".`);
  }

  private async cmdRemove(arg: unknown): Promise<void> {
    const a = await this.resolve(arg, 'Pick the account to remove');
    if (!a) return;
    const why =
      a.id === this.currentId
        ? 'It is the account in use: its token stays in claudeCode.environmentVariables until you switch'
        : `${hasToken(a) ? `Its saved token${a.usageLogin ? ' and its saved login are' : ' is'}` : 'Its saved login is'} deleted too. Add it again to undo`;
    const ok = await this.confirm(`Remove "${a.label}"?`, why, [{ label: `Remove "${a.label}"` }]);
    if (!ok) return;
    await this.store.remove(a.id);
    if (a.usageLogin) await this.dropUsageLogin(a);
    await this.refreshCurrent();
  }

  /**
   * Saves a login of an account, made with `claude auth login` in a Claude Code config folder of its own: its usage is
   * read with /usage there, which costs no quota (see readUsage), and switching to the account moves the login into
   * Claude Code's own login, so Remote Control works (see moveLoginTo). The login cannot be matched to the token (the
   * token cannot read its profile), so when the account is named with an email, that email is filled in on the sign-in
   * page, and a login to another email is kept only if the user says so.
   */
  private async cmdUsageSignIn(arg: unknown): Promise<void> {
    const a = await this.resolve(arg, 'Pick the account to save a login of, for Remote Control', (x) => !x.usageLogin);
    if (!a) return;
    if (this.signIn) {
      void vscode.window.showInformationMessage('Another sign-in is still running. Finish or cancel it first.');
      return;
    }
    const title = `Sign In to "${a.label}" for Remote Control`;
    const source = await this.chooseTokenSource(title, ['openBrowser', 'copyLink'], `How do you want to sign in to "${a.label}"?`);
    if (!source) return;
    const login = await this.saveLogin(a, title, source === 'openBrowser');
    if (!login) return;
    const now = this.store.get(a.id) ?? a;
    const who = login.email ?? 'an account with no email';
    void vscode.window.showInformationMessage(
      login.movable
        ? `"${now.label}" (${who}) has a saved login: switching to it uses Claude Code's login, so Remote Control works, and its usage is checked for free.`
        : `"${now.label}" (${who}) now checks its usage with /usage, without spending its quota.`,
    );
    await this.refreshUsage(true, a.id);
    // In use by its token: from now on through its login.
    if (login.movable && this.currentId === a.id) await this.queued(() => this.switchTo(this.store.get(a.id) ?? now, `"${now.label}" has a saved login now. `));
  }

  /**
   * Signs in with `claude auth login` into dir, a Claude Code config folder of its own (cleared first: a folder left from
   * an earlier try may hold another account's login), and reads back who signed in. email, when given, is filled in on
   * the sign-in page. Undefined, with dir deleted, when nothing usable was saved: the user is told why, unless they
   * cancelled. movable: the login can go into /login (see moveLoginTo), which needs it in a file this extension reads
   * (Windows, Linux) and the scope Remote Control needs.
   */
  private async loginInto(
    dir: string,
    title: string,
    openBrowser: boolean,
    email?: string,
    hint?: string,
  ): Promise<{ email?: string; uuid?: string; movable: boolean } | undefined> {
    // Before the folder is cleared: a running sign-in may be writing to it.
    if (this.signIn) {
      void vscode.window.showInformationMessage('Another sign-in is still running. Finish or cancel it first.');
      return undefined;
    }
    const work = this.ctx.globalStorageUri.fsPath;
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    const ok = await this.browserSignIn(
      title,
      openBrowser,
      'claude auth login',
      () => {
        const run = new LoginRun(work, dir, email, SIGN_IN_TIMEOUT_MS);
        return { run, result: run.done.then(() => true) };
      },
      hint,
    );
    if (!ok) {
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      return undefined;
    }
    const status = await loginStatus(dir, work).catch((e: Error) => {
      this.log.error(`${title}: ${e.message}`);
      return undefined;
    });
    if (!status?.loggedIn || status.authMethod !== 'claude.ai') {
      await this.discardLogin(dir);
      void vscode.window.showErrorMessage(
        status?.loggedIn ? 'That sign-in is not a Claude subscription (Pro, Max, Team), so it has no usage limits to check.' : 'Claude Code did not save the sign-in.',
      );
      return undefined;
    }
    const saved = await readStoredLogin(dir);
    const movable = !!saved?.scopes.includes(SESSIONS_SCOPE);
    return { email: status.email, uuid: saved?.accountUuid, movable };
  }

  /** Signs the login in dir out and deletes the folder. Errors are logged, not thrown. */
  private async discardLogin(dir: string): Promise<void> {
    await logout(dir, this.ctx.globalStorageUri.fsPath).catch((e: Error) => this.log.warn(`Signing out ${dir}: ${e.message}`));
    await fs.promises.rm(dir, { recursive: true, force: true }).catch((e) => this.log.warn(`Could not delete ${dir}: ${(e as Error).message}`));
  }

  /**
   * Signs in to an account with `claude auth login` and saves that login on the account (see cmdUsageSignIn). When the
   * account is named with an email, that email is filled in on the sign-in page, and a login to another email is kept
   * only if the user says so. Resolves with the email the login signs in with, and whether it can go into /login
   * (movable); undefined when nothing was saved.
   */
  private async saveLogin(a: Account, title: string, openBrowser: boolean): Promise<{ email?: string; movable: boolean } | undefined> {
    const dir = this.usageLoginDir(a.id);
    const email = isPlainEmail(a.label) ? a.label.trim() : undefined;
    const login = await this.loginInto(dir, title, openBrowser, email);
    if (!login) return undefined;
    const now = this.store.get(a.id); // the account may have been removed meanwhile
    if (!now) {
      await this.discardLogin(dir);
      return undefined;
    }
    const who = login.email ?? 'an account with no email';
    if (email && login.email && !sameName(email, login.email)) {
      const keep = await this.confirm(
        `Signed in as ${who}, not ${email}. Keep it for "${now.label}"?`,
        `The usage shown for "${now.label}" would be the usage of ${who}. Keep it only if both are one Claude account.`,
        [{ label: 'Keep' }],
      );
      if (!keep) {
        await this.discardLogin(dir);
        return undefined;
      }
    }
    // Signed in from "Save a login for Remote Control": the user asked for it to go into /login.
    await this.store.update(a.id, (x) => (x.usageLogin = { email: login.email, uuid: login.uuid, remote: true }));
    this.log.info(
      `Saved a login of "${now.label}": ${who}. Its usage is read with /usage from now on` +
        (login.movable
          ? ', and switching to it moves this login into /login, for Remote Control.'
          : '. Claude Code keeps it out of reach of this extension, so it cannot go into /login.'),
    );
    return { email: login.email, movable: login.movable };
  }

  /**
   * Removes an account's saved login: switching to it uses its token again, and reading its usage costs a little quota.
   * A login in /login stays there: it is Claude Code's own login now.
   */
  private async cmdUsageSignOut(arg: unknown): Promise<void> {
    const a = await this.resolve(arg, 'Pick the account whose saved login to remove', (x) => !!x.usageLogin && hasToken(x));
    if (!a?.usageLogin) return;
    if (!hasToken(a)) {
      void vscode.window.showInformationMessage(`"${a.label}" signs in with its saved login only. Remove the account instead, or give it a token first.`);
      return;
    }
    await this.store.update(a.id, (x) => delete x.usageLogin);
    await this.dropUsageLogin(a);
    this.log.info(`Saved login of "${a.label}" removed.`);
    void vscode.window.showInformationMessage(`"${a.label}" has no saved login now: switching to it uses its token, and checking its usage spends a little of its quota.`);
  }

  /**
   * Lets a login kept for usage checks only (one saved by 0.5.3 or 0.5.4, or one the user kept so) go into /login when
   * its account is switched to, for Remote Control (see loginCanMove).
   */
  private async cmdLoginForRemote(arg: unknown): Promise<void> {
    const a = await this.resolve(arg, 'Pick the account whose saved login to use for Remote Control', (x) => !!x.usageLogin && !loginCanMove(x));
    if (!a?.usageLogin || loginCanMove(a)) return;
    await this.store.update(a.id, (x) => {
      if (x.usageLogin) x.usageLogin.remote = true;
    });
    this.log.info(`The saved login of "${a.label}" goes into /login when it is switched to, for Remote Control.`);
    if (!this.cfg().get<boolean>('switchLogins', true)) {
      void vscode.window.showInformationMessage(`"${a.label}" may use its saved login, but claudeAccounts.switchLogins is off: switching still uses tokens.`);
      return;
    }
    void vscode.window.showInformationMessage(
      `Switching to "${a.label}" now moves its saved login into Claude Code's own login (/login), so Remote Control works. The login /login has is kept on its own account.`,
    );
    // In use by its token: from now on through its login.
    if (this.currentId === a.id) await this.queued(() => this.switchTo(this.store.get(a.id) ?? a, `"${a.label}" uses its saved login now. `));
  }

  /**
   * Asks about logins saved by 0.5.3 or 0.5.4, only to check usage (see loginCanMove): whether switching to their
   * accounts may move them into /login, for Remote Control, which replaces the login /login has. Until the user
   * answers, those accounts switch with their tokens, as before. From the focused window (see tick), once a day across
   * windows until answered. Not asked where logins do not move: with claudeAccounts.switchLogins off, or where Claude
   * Code keeps logins out of files.
   */
  private async askAboutOldLogins(): Promise<void> {
    if (this.oldLoginsAsking || !this.cfg().get<boolean>('switchLogins', true)) return;
    if (!oldUsageLogins(this.store.list()).length) return;
    if (Date.now() - this.ctx.globalState.get<number>(OLD_LOGINS_ASKED_KEY, 0) < OLD_LOGINS_ASK_GAP_MS) return;
    this.oldLoginsAsking = true;
    try {
      await this.askAboutOldLoginsNow();
    } finally {
      this.oldLoginsAsking = false;
    }
  }

  private async askAboutOldLoginsNow(): Promise<void> {
    const old: Account[] = [];
    for (const a of oldUsageLogins(this.store.list())) if (await readStoredLogin(this.usageLoginDir(a.id))) old.push(a);
    if (!old.length) return;
    await this.ctx.globalState.update(OLD_LOGINS_ASKED_KEY, Date.now());
    const one = old.length === 1;
    const names = old.map((a) => `"${a.label}"`).join(', ');
    const USE = 'Use for Remote Control';
    const KEEP = 'Keep Using Tokens';
    const pick = await vscode.window.showInformationMessage(
      `${names} ${one ? 'has a login' : 'have logins'} saved by an earlier version, only to check usage. Switching to ${one ? 'it' : 'one of them'} ` +
        `can now go through Claude Code's own login (/login), so Remote Control works: its login takes the place of the one in /login, ` +
        `which is kept on its own account. Until you choose, ${one ? 'it switches with its token' : 'they switch with their tokens'}, as before.`,
      USE,
      KEEP,
    );
    if (pick !== USE && pick !== KEEP) return;
    const remote = pick === USE;
    for (const a of old) {
      // Answered meanwhile in another window: that answer stands.
      await this.store.update(a.id, (x) => {
        if (x.usageLogin && x.usageLogin.remote === undefined) x.usageLogin.remote = remote;
      });
    }
    this.log.info(
      remote
        ? `Saved logins of ${names} go into /login when switched to, for Remote Control.`
        : `Saved logins of ${names} are kept for usage checks only: switching uses tokens. Each one's ⋯ menu can change that.`,
    );
  }

  private async cmdRunSetupToken(): Promise<void> {
    // In the editor area, not the panel: when its screen is taller than the terminal, claude draws only the
    // bottom rows, and in a short panel the token line is never printed at all.
    const env: Record<string, string | null> = { CLAUDE_CODE_OAUTH_TOKEN: null }; // only adds a warning to the screen
    const bundled = claudeFallbackDir();
    if (bundled && !claudeOnPath(process.env)) {
      const key = pathKey(process.env);
      env[key] = [process.env[key], bundled].filter(Boolean).join(path.delimiter);
    }
    const term = vscode.window.createTerminal({ name: 'claude setup-token', location: vscode.TerminalLocation.Editor, env });
    term.show();
    term.sendText('claude setup-token');
    const pick = await vscode.window.showInformationMessage(
      'A sign-in page opens in your browser. Sign in to the account you want to add (use a private window if the browser is signed in to another one). Then copy the token from the terminal and click "Paste Token". If the token does not show, make the terminal taller and run it again.',
      'Paste Token',
    );
    if (pick) await vscode.commands.executeCommand('claudeAccounts.addWithToken');
  }
}
