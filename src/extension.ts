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
  earliestReset,
  formatDuration,
  formatTime,
  freeDefaultName,
  isAvailable,
  isLimited,
  isPlainEmail,
  isPlausibleToken,
  lastErrorLine,
  Limit,
  limitLabel,
  loginBlock,
  LoginInfo,
  nameTakenBy,
  normalizeToken,
  parseLoginInfo,
  pickNext,
  readEnvVar,
  readTokenFromEnvVars,
  sameName,
  sameQuota,
  TranscriptEvent,
  usageLabel,
  withoutToken,
  withToken,
} from './core';
import { SwitchBroadcast } from './broadcast';
import { BusySessions } from './busy';
import { canReopenClaudeTabs, reopenClaudeTabs } from './claudeTabs';
import { afterCheck, nextCheckAt, UsageVia } from './throttle';
import { LoginRun, SetupTokenRun, SignInCancelled, SignInFailed } from './signin';
import { AccountStore } from './store';
import { fetchLoginUsage, fetchUsage, loginStatus, logout, UsageResult } from './usage';
import { AccountsView, describe, liveWindows, SignInState, UsageEntry, usageSummary, Using, ViewMessage, ViewState } from './view';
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
/** Errors older than this when first read are history, not news. */
const RECENT_EVENT_MS = 10 * 60 * 1000;
/** While a restart after a switch waits for Claude sessions to finish their turn, they are checked this often. */
const RESTART_POLL_MS = 5_000;
/** claudeAccounts.afterSwitch values that restart Claude sessions after a switch (see restartWhenIdle). */
const RESTART_MODES = new Set(['restartClaude', 'restartExtensions', 'reloadWindow']);
const NONE_LEFT_WARN_INTERVAL_MS = 10 * 60 * 1000;
const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;
const USAGE_KEY = 'claudeAccounts.usage';
/** How old a usage reading may get before the focused window asks again. Each check is a small request through Claude Code. */
const USAGE_TTL_MS = 10 * 60 * 1000;
/** How many usage checks run at once. Each one is a claude process for a few seconds. */
const USAGE_PARALLEL = 4;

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
  /** Set while a switch away from an account that ran out runs (see forLimit). */
  private limitSwitch = false;
  private currentId: string | undefined;
  private switchQueue: Promise<unknown> = Promise.resolve();
  private lastNoneLeftWarn = 0;
  private ticking = false;
  private signIn?: { run: SignInRun; state: SignInState };
  /** Accounts whose usage check is queued or running. */
  private readonly usageChecking = new Set<string>();
  /** Claude Code's /login account, from its global config. undefined: not read yet or unreadable; null: nobody signed in. */
  private loginInfo: LoginInfo | null | undefined;
  /** File, mtime and size of the global config when it was last read. */
  private loginInfoStamp = '';
  /** Pairs of accounts already asked about this session (see findSameAccounts), and whether a question is open. */
  private readonly sameAsked = new Set<string>();
  private sameAsking = false;

  constructor(private readonly ctx: vscode.ExtensionContext) {
    this.store = new AccountStore(ctx);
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
      { dispose: () => clearTimeout(this.restartTimer) },
    );
    this.registerCommands();
    this.broadcast.start();

    this.disposables.push(
      this.store.onDidChange(() => this.render()),
      this.ctx.secrets.onDidChange(() => void this.refreshCurrent()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration(`${CLAUDE_SECTION}.${ENV_KEY}`)) {
          void this.refreshCurrent();
          if (this.watcher && this.watcher.dir !== this.projectsDir()) this.startWatcher();
        }
        if (e.affectsConfiguration('claudeAccounts.projectsDir')) this.startWatcher();
        if (e.affectsConfiguration('claudeAccounts.autoSwitch')) {
          this.syncAutoSwitchContext();
          this.render();
        }
      }),
      vscode.window.onDidChangeWindowState((s) => {
        if (s.focused) void this.tick();
      }),
    );
    const timer = setInterval(() => void this.tick(), 30_000);
    this.disposables.push({ dispose: () => clearInterval(timer) });

    this.syncAutoSwitchContext();
    await this.refreshCurrent();
    this.startWatcher();
    await this.tick();
  }

  dispose(): void {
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
    return !!a.login && this.loginInfo !== null;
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

  private settingVars(): unknown {
    return vscode.workspace.getConfiguration(CLAUDE_SECTION).get<unknown>(ENV_KEY);
  }

  private settingToken(): string | undefined {
    return readTokenFromEnvVars(this.settingVars());
  }

  private async refreshCurrent(): Promise<void> {
    this.currentId = (await this.store.findByToken(this.settingToken()))?.id;
    this.render();
  }

  private render(): void {
    this.view.update();
    const s = this.viewState();
    const current = s.accounts.find((a) => a.id === s.currentId);
    if (s.accounts.length === 0) {
      this.status.hide();
      return;
    }
    const autoNote = s.autoSwitch ? 'Auto-switch on limit: on.' : 'Auto-switch on limit: OFF.';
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
        md.appendMarkdown(`${usageLabel(brief.key)}: ${Math.round(brief.percent)}% used${brief.left ? `, resets in ${brief.left}` : ''}\n\n`);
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

  private async onViewMessage(m: Exclude<ViewMessage, { type: 'ready' } | { type: 'command' } | { type: 'renameEnd' }>): Promise<void> {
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
   * switch (see restartWhenIdle). Any other switch, an account picked by hand above all, only reopens Claude's tabs.
   */
  private async forLimit<T>(run: () => Promise<T>): Promise<T> {
    this.limitSwitch = true;
    try {
      return await run();
    } finally {
      this.limitSwitch = false;
    }
  }

  private async switchTo(target: Account, reason: string): Promise<boolean> {
    // The account /login signs in to: the login is the same Claude account, and Remote Control works on it, not on the token.
    if (this.usesLogin(target)) return this.useClaudeLogin(reason, target);
    const token = await this.store.getToken(target.id);
    if (!token) {
      void vscode.window.showErrorMessage(`No saved token for "${target.label}". Use "Update Token".`);
      return false;
    }
    const from = this.store.get(this.currentId ?? '');
    await this.watcher?.pinBeforeSwitch(this.currentId);
    await this.writeToken(token);
    this.currentId = target.id;
    await this.ctx.globalState.update(LAST_SWITCH_KEY, Date.now());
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
   * via: the account linked to the login, when the switch was to that account. Returns whether new sessions use the login.
   */
  private async useClaudeLogin(reason = '', via?: Account): Promise<boolean> {
    if (!this.settingToken()) {
      void vscode.window.showInformationMessage("New Claude sessions already use Claude Code's own login.");
      return true;
    }
    const from = this.store.get(this.currentId ?? '');
    await this.watcher?.pinBeforeSwitch(this.currentId);
    const claude = vscode.workspace.getConfiguration(CLAUDE_SECTION);
    const rest = withoutToken(claude.inspect<unknown>(ENV_KEY)?.globalValue);
    await claude.update(ENV_KEY, rest.length ? rest : undefined, vscode.ConfigurationTarget.Global);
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
    const to = via ? `"${via.label}" through Claude Code's own login` : "Claude Code's own login";
    this.log.info(`Switched account: ${from?.label ?? '(unknown)'} → ${to} (no token set)${reason ? ` (${reason.trim()})` : ''}`);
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

  /**
   * What follows a switch, by claudeAccounts.afterSwitch. offerLogin: the switch went to an account token, so offer the login back.
   * restartClaude (the default), restartExtensions and reloadWindow restart this window's Claude sessions once they finish
   * their turn, saying nothing (see restartWhenIdle): the switch is in the log, and the status bar shows the new account.
   * Every switch is announced to the other windows, which follow their own afterSwitch (see onOtherWindowSwitched).
   */
  private afterSwitch(msg: string, offerLogin = false): void {
    const mode = this.afterSwitchMode();
    const limit = this.limitSwitch;
    const told = this.broadcast.announce(limit);
    if (RESTART_MODES.has(mode)) {
      // After the signal is written: the restart would cut the write short.
      void told.then(() => this.restartWhenIdle(limit));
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
    return this.cfg().get<string>('afterSwitch', 'restartClaude');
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
    this.restartWhenIdle(limit);
  }

  /**
   * Restarts this window's Claude sessions, so they run on the token now in the setting. restartClaude closes and
   * reopens Claude Code's session tabs (reopenClaudeSessions), touching nothing else: restarting the extension host makes
   * every extension of the window start again, which stalls VS Code. Only after a switch away from an account that ran
   * out (limit, see forLimit), and only where a session of this window stopped on it within the hour, it restarts the
   * extension host instead, as restartExtensions does: Claude Code continues such a step only in sessions it restarts
   * itself (claudeCode.continueAfterReload), while a reopened tab waits for a message. An account picked by hand never
   * restarts the extension host. restartExtensions restarts the extension host (Claude Code reopens its sessions; the
   * window, editors and terminals stay). reloadWindow reloads the whole window.
   * It waits until no Claude session of this window is in the middle of a turn, so no answer is cut, and says nothing.
   * No restart loop: the error that caused a switch is older than lastSwitchAt, so it is ignored afterwards.
   */
  private restartWhenIdle(limit: boolean): void {
    // A restart already waiting runs on the latest token; one switch that ran out among them lets stopped chats continue.
    this.restartForLimit ||= limit;
    if (this.restartTimer !== undefined) return;
    const busy = new BusySessions(this.projectsDir());
    const owns = (cwd: string | undefined) => this.ownsCwd(cwd);
    let waiting = 0;
    const attempt = async (): Promise<void> => {
      let mode = this.afterSwitchMode();
      if (!RESTART_MODES.has(mode)) {
        this.restartTimer = undefined;
        this.restartForLimit = false;
        this.log.info(`No restart: claudeAccounts.afterSwitch is now "${mode}".`);
        return;
      }
      const working = await busy.working(owns).catch(() => []);
      if (working.length) {
        if (!waiting++) {
          const names = working.map((f) => path.basename(f, '.jsonl')).join(', ');
          this.log.info(`Restart waits for ${working.length === 1 ? 'a Claude session' : `${working.length} Claude sessions`} of this window to finish its turn: ${names}`);
        }
        this.restartTimer = setTimeout(() => void attempt(), RESTART_POLL_MS);
        return;
      }
      const limit = this.restartForLimit;
      this.restartForLimit = false;
      if (mode === 'restartClaude') {
        const stopped = limit ? await busy.stopped(owns).catch(() => []) : [];
        if (!stopped.length) {
          await this.reopenClaudeSessions(busy, owns);
          this.restartTimer = undefined;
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

  /** Switches to the next available account (step -1: the previous one), or explains why there is none. */
  private async switchAway(reason: string, step: 1 | -1 = 1): Promise<boolean> {
    const now = Date.now();
    const list = this.store.list();
    // On Claude Code's own login, the linked account is the one in use: same Claude account, same limits.
    const from = this.currentId ?? (this.using() === 'login' ? this.loginAccount()?.id : undefined);
    const next = pickNext(list, from, now, step);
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
    });
    this.watcher.start();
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
        await this.forLimit(() => this.switchAway(reason));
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
   * Clears limits that have reset and, if the current account is still blocked, moves to one that is back.
   * Only the focused window does this (expired limits already show as available everywhere), so several
   * open windows do not all announce it, and an unfocused window cannot clear a limit before the focused one acts.
   */
  private async tick(): Promise<void> {
    await this.refreshLoginInfo();
    this.render();
    if (vscode.window.state.focused) void this.refreshUsage(false);
    if (this.ticking || !vscode.window.state.focused) return;
    this.ticking = true;
    try {
      await this.syncLoginAccount();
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
    } finally {
      this.ticking = false;
    }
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
  }

  /**
   * One account's usage. Where a login of the account exists, Claude Code's /usage reads it without spending quota: the
   * account's own usage login (see cmdUsageSignIn), or Claude Code's own login for the account linked to it. Otherwise,
   * or when that login is gone, one Haiku request with its token (fetchUsage). Undefined without a token to fall back on.
   * via: how it was read, which decides how soon it may be read again (throttle.ts).
   */
  private async readUsage(a: Account): Promise<(UsageResult & { via: UsageVia }) | undefined> {
    const work = this.ctx.globalStorageUri.fsPath;
    if (a.usageLogin) {
      const dir = this.usageLoginDir(a.id);
      const r = await fetchLoginUsage(dir, work);
      if (r.ok || !r.signedOut) return { ...r, via: 'login' };
      // Only a login Claude Code says is gone is dropped, not one that failed to answer once.
      const status = await loginStatus(dir, work).catch(() => undefined);
      if (status?.loggedIn !== false) return { ok: false, error: r.error, via: 'login' };
      // Signed out, expired or revoked: its token reads the usage again, and the user may sign in again.
      this.log.warn(`The usage sign-in of "${a.label}" no longer works (${r.error}). Its usage is read with its token again.`);
      await this.store.update(a.id, (x) => delete x.usageLogin);
      void fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      void vscode.window
        .showWarningMessage(`The usage sign-in of "${a.label}" no longer works, so checking its usage spends a little of its quota again.`, 'Sign In Again')
        .then((pick) => {
          if (pick) void vscode.commands.executeCommand('claudeAccounts.usageSignIn', { id: a.id });
        });
    } else if (this.usesLogin(a)) {
      const r = await fetchLoginUsage(this.claudeConfigDir(), work);
      if (r.ok || !r.signedOut) return { ...r, via: 'login' };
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

  /** Signs an account's usage login out and deletes its folder. Errors are logged, not thrown: the account goes on without it. */
  private async dropUsageLogin(a: Account): Promise<void> {
    const dir = this.usageLoginDir(a.id);
    try {
      await logout(dir, this.ctx.globalStorageUri.fsPath);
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
    const token = await this.store.getToken(drop.id);
    if (!token) return;
    const keepInUse = this.currentId === keep.id;
    await this.store.setToken(keep.id, token);
    await this.store.update(keep.id, (x) => {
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
    // Its usage login lives in a folder named after it; keep can sign in for usage itself.
    if (drop.usageLogin) await this.dropUsageLogin(drop);
    // The setting held keep's old token: new sessions get the token keep has now (the same Claude account).
    if (keepInUse) await this.writeToken(token);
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
    reg('claudeAccounts.importCurrent', () => this.cmdImportCurrent());
    reg('claudeAccounts.pick', () => this.cmdPick());
    reg('claudeAccounts.setCurrent', async (arg) => {
      const a = await this.resolve(arg, 'Pick the account to use');
      if (a) await this.useAccount(a);
    });
    reg('claudeAccounts.useClaudeLogin', () => this.queued(() => this.useClaudeLogin()));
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
    reg('claudeAccounts.usageSignIn', (arg) => this.cmdUsageSignIn(arg));
    reg('claudeAccounts.usageSignOut', (arg) => this.cmdUsageSignOut(arg));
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
  private signInWithBrowser(title: string, openBrowser: boolean): Promise<string | undefined> {
    return this.browserSignIn(title, openBrowser, 'claude setup-token', () => {
      const run = new SetupTokenRun(this.ctx.globalStorageUri.fsPath, SIGN_IN_TIMEOUT_MS);
      return { run, result: run.token };
    });
  }

  /**
   * One sign-in in the browser, shown in a notification and in the Accounts view: start begins the claude command,
   * whose sign-in link goes to the browser (or the clipboard). Resolves with the command's result, or undefined when the
   * sign-in was cancelled or failed (the user is told). Only one sign-in runs at a time.
   */
  private async browserSignIn<T>(
    title: string,
    openBrowser: boolean,
    program: string,
    start: () => { run: SignInRun; result: Promise<T> },
  ): Promise<T | undefined> {
    if (this.signIn) {
      void vscode.window.showInformationMessage('Another sign-in is still running. Finish or cancel it first.');
      return undefined;
    }
    const { run, result } = start();
    this.signIn = { run, state: { title, stage: 'starting' } };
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
              this.setSignInState({ title, stage: 'waiting', url });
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
      this.signIn = undefined;
      this.render();
    }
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
    const token = await this.tokenFrom(source, title);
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
      // A pasted token is still on the clipboard; a token from sign-in exists nowhere else, so keep it.
      if (!typed && source === 'paste') return;
      label = typed || fallback;
    }
    const account = await this.store.add(label, token);
    await this.refreshCurrent();
    const naming = inView ? this.nameInView(account.id, this.suggestedName(account.id)) : undefined;
    const named = naming ? await naming : undefined;
    if (named) label = this.store.get(account.id)?.label ?? label; // saved, and checked against the login, by the rename message
    else await this.autoLinkLogin();
    // Read every account's usage together, so a token of an account already in the list shows up (findSameAccounts).
    void this.refreshUsage(true);
    if (this.currentId === account.id) {
      void vscode.window.showInformationMessage(`Added "${label}". It is the account in use.`);
      return;
    }
    const pick = await vscode.window.showInformationMessage(`Added "${label}".`, 'Use Now');
    if (pick) await this.useAccount(this.store.get(account.id) ?? account);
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
      await this.queued(() => this.switchTo(a, ''));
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
        await this.queued(() => this.switchTo(a, ''));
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
    const title = `New Token for "${a.label}"`;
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
    void vscode.window.showInformationMessage(`Updated the token of "${a.label}".`);
  }

  private async cmdRemove(arg: unknown): Promise<void> {
    const a = await this.resolve(arg, 'Pick the account to remove');
    if (!a) return;
    const why =
      a.id === this.currentId
        ? 'It is the account in use: its token stays in claudeCode.environmentVariables until you switch'
        : `Its saved token${a.usageLogin ? ' and its usage sign-in are' : ' is'} deleted too. Add it again to undo`;
    const ok = await this.confirm(`Remove "${a.label}"?`, why, [{ label: `Remove "${a.label}"` }]);
    if (!ok) return;
    await this.store.remove(a.id);
    if (a.usageLogin) await this.dropUsageLogin(a);
    await this.refreshCurrent();
  }

  /**
   * Signs an account in a second time, with `claude auth login` in a Claude Code config folder of its own, so its usage is
   * read with /usage there, which costs no quota (see readUsage). The account's token still does the work in Claude Code.
   * The login cannot be matched to the token (the token cannot read its profile), so when the account is named with an
   * email, that email is filled in on the sign-in page, and a login to another email is kept only if the user says so.
   */
  private async cmdUsageSignIn(arg: unknown): Promise<void> {
    const a = await this.resolve(arg, 'Pick the account to sign in to, to check its usage for free', (x) => !x.usageLogin);
    if (!a) return;
    // Before the folder below is cleared: a running sign-in may be writing to it.
    if (this.signIn) {
      void vscode.window.showInformationMessage('Another sign-in is still running. Finish or cancel it first.');
      return;
    }
    const work = this.ctx.globalStorageUri.fsPath;
    const dir = this.usageLoginDir(a.id);
    const title = `Sign In to Check Usage of "${a.label}"`;
    const source = await this.chooseTokenSource(title, ['openBrowser', 'copyLink'], `How do you want to sign in to "${a.label}"?`);
    if (!source) return;
    const email = isPlainEmail(a.label) ? a.label.trim() : undefined;
    // A folder left from an earlier try may hold another account's login.
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    const ok = await this.browserSignIn(title, source === 'openBrowser', 'claude auth login', () => {
      const run = new LoginRun(work, dir, email, SIGN_IN_TIMEOUT_MS);
      return { run, result: run.done.then(() => true) };
    });
    if (!ok) {
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      return;
    }
    const status = await loginStatus(dir, work).catch((e: Error) => {
      this.log.error(`Usage sign-in of "${a.label}": ${e.message}`);
      return undefined;
    });
    const now = this.store.get(a.id); // the account may have been removed meanwhile
    if (!now || !status?.loggedIn || status.authMethod !== 'claude.ai') {
      await this.dropUsageLogin(a);
      if (now) {
        void vscode.window.showErrorMessage(
          status?.loggedIn ? 'That sign-in is not a Claude subscription (Pro, Max, Team), so it has no usage limits to check.' : 'Claude Code did not save the sign-in.',
        );
      }
      return;
    }
    const who = status.email ?? 'an account with no email';
    if (email && status.email && !sameName(email, status.email)) {
      const keep = await this.confirm(
        `Signed in as ${who}, not ${email}. Keep it for "${now.label}"?`,
        `The usage shown for "${now.label}" would be the usage of ${who}. Keep it only if both are one Claude account.`,
        [{ label: 'Keep' }],
      );
      if (!keep) {
        await this.dropUsageLogin(now);
        return;
      }
    }
    await this.store.update(a.id, (x) => (x.usageLogin = { email: status.email }));
    this.log.info(`Usage sign-in of "${now.label}": ${who}. Its usage is read with /usage from now on.`);
    void vscode.window.showInformationMessage(`"${now.label}" (${who}) now checks its usage with /usage, without spending its quota.`);
    await this.refreshUsage(true, a.id);
  }

  /** Signs an account's usage login out: its usage is read with its token again, which costs a little quota. */
  private async cmdUsageSignOut(arg: unknown): Promise<void> {
    const a = await this.resolve(arg, 'Pick the account to stop checking usage for free', (x) => !!x.usageLogin);
    if (!a?.usageLogin) return;
    await this.store.update(a.id, (x) => delete x.usageLogin);
    await this.dropUsageLogin(a);
    this.log.info(`Usage sign-in of "${a.label}" removed.`);
    void vscode.window.showInformationMessage(`"${a.label}" checks its usage with its token again, which spends a little of its quota.`);
  }

  private async cmdRunSetupToken(): Promise<void> {
    // In the editor area, not the panel: when its screen is taller than the terminal, claude draws only the
    // bottom rows, and in a short panel the token line is never printed at all.
    const term = vscode.window.createTerminal({
      name: 'claude setup-token',
      location: vscode.TerminalLocation.Editor,
      env: { CLAUDE_CODE_OAUTH_TOKEN: null }, // only adds a warning to the screen
    });
    term.show();
    term.sendText('claude setup-token');
    const pick = await vscode.window.showInformationMessage(
      'A sign-in page opens in your browser. Sign in to the account you want to add (use a private window if the browser is signed in to another one). Then copy the token from the terminal and click "Paste Token". If the token does not show, make the terminal taller and run it again.',
      'Paste Token',
    );
    if (pick) await vscode.commands.executeCommand('claudeAccounts.addWithToken');
  }
}
