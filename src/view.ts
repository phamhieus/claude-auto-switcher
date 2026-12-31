import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { Account, formatTime, health, Health, isLimited, Limit, limitLabel, limitWindowMs, loginCanMove, SwitchAt, usageLabel, UsageWindow } from './core';
import type { TelegramView } from './telegram';
import type { UsageVia } from './throttle';

export interface SignInState {
  title: string;
  /** starting: setup-token is starting up. waiting: the link is out and the user is signing in. */
  stage: 'starting' | 'waiting';
  url?: string;
  /** What to do on the sign-in page, in place of the usual words. */
  hint?: string;
}

/** What the last usage checks of one account found. Kept in globalState, so it shows at once after a reload. */
export interface UsageEntry {
  windows?: UsageWindow[];
  /** When windows was read. */
  fetchedAt?: number;
  /** When the last check ran, whether it worked or not. */
  checkedAt?: number;
  /** Why the last check failed; windows then still holds the last good reading. */
  error?: string;
  /** Do not ask again before this: the last check failed (see afterCheck in throttle.ts). */
  retryAt?: number;
  /** How the last check read the usage. */
  checkedWith?: UsageVia;
  /** Failed checks in a row. */
  failures?: number;
}

/** What new sessions use: an account from the list, Claude Code's own login (no token set), or a token not in the list. */
export type Using = 'account' | 'login' | 'other';

export interface ViewState {
  accounts: Account[];
  currentId: string | undefined;
  now: number;
  autoSwitch: boolean;
  /** The auto-switch thresholds: auto-switch moves on at this percent of the 5-hour or the weekly usage. */
  switchAt: SwitchAt;
  /** The last automatic switch, until it is dismissed, another switch is made, or the window it was about resets. */
  switched?: SwitchNote;
  signIn?: SignInState;
  usage: Record<string, UsageEntry>;
  usageLoading: boolean;
  /** Accounts whose usage check is queued or running. */
  usageChecking: string[];
  using: Using;
  /** What keeps Claude Code's own login out of usage now, if anything. */
  loginBlock?: Limit;
  /** The email Claude Code's own login signs in with, when known. */
  loginEmail?: string;
  /** The login's name (displayName, else fullName), when known. */
  loginDisplayName?: string;
  /** Claude Code's global config has no signed-in account. */
  loginSignedOut: boolean;
  /** This extension's version, shown at the bottom of the view. */
  version: string;
  /** A switch under way: the account it goes to, or '/login' for Claude Code's own login with no account linked. */
  switching?: string;
  /** Each account's plan (subscriptionType of the login it is used or read through), where known. */
  plans: Record<string, string | undefined>;
  /** The plan of the login in /login, where known. */
  loginPlan?: string;
  /** The Telegram bot and its Claude session. */
  telegram?: TelegramView;
}

/** An automatic switch, as the view tells of it: "Switched to Personal. Work at 96% · resets 14:00". */
export interface SwitchNote {
  /** The names of the account switched away from and of the one switched to. */
  from: string;
  to: string;
  /** early: the account switched away from reached an auto-switch threshold; limit: it hit a usage limit. */
  why: 'early' | 'limit';
  /** The usage window it was on (five_hour, seven_day…), how much of it was used, and when it resets: where known. */
  window?: string;
  percent?: number;
  resetsAt?: number;
  /** The usage limit hit ("5-hour limit"), when why is limit. */
  limit?: string;
  at: number;
}

/** The usage windows still current: a window whose reset time has passed is back at 0%. */
export function liveWindows(e: UsageEntry | undefined, now: number): UsageWindow[] {
  return (e?.windows ?? []).map((w) => (w.resetsAt !== undefined && w.resetsAt <= now ? { key: w.key, percent: 0 } : w));
}

/** "5-hour 62% · Weekly 24%" */
export function usageSummary(e: UsageEntry | undefined, now: number): string {
  return liveWindows(e, now)
    .map((w) => `${usageLabel(w.key)} ${Math.round(w.percent)}%`)
    .join(' · ');
}

/** Short status shown next to an account in quick picks and the status bar tooltip. */
export function describe(a: Account, s: { currentId?: string; now: number }): string {
  const parts: string[] = [];
  if (a.id === s.currentId) parts.push('active');
  const h = health(a, s.now);
  if (h === 'rejected') parts.push('token rejected');
  else if (h === 'disabled') parts.push('disabled');
  if (isLimited(a, s.now)) parts.push(`${limitLabel(a.limitType)} · resets ${formatTime(a.limitedUntil!, s.now)}`);
  if (parts.length === 0 || (parts.length === 1 && a.id === s.currentId)) parts.push(a.tokenHint || (a.usageLogin ? 'saved login' : 'sign in again'));
  if (a.login) parts.push('/login');
  return parts.join(' · ');
}

/** What the webview gets for one account. Times are epoch ms; the webview formats them and counts down. */
interface Card {
  id: string;
  label: string;
  tokenHint: string;
  enabled: boolean;
  current: boolean;
  health: Health;
  limitLabel?: string;
  /** The usage window the limit is on (five_hour, seven_day…), when known: the view counts down in that window's row. */
  limitType?: string;
  limitedUntil?: number;
  windowMs?: number;
  authError?: string;
  /** Its usage check is queued or running. */
  checking: boolean;
  /** Linked to Claude Code's own login (the same Claude account). */
  login: boolean;
  /** Linked, and the login is what new sessions use. */
  loginActive: boolean;
  /** Signed in a second time to read its usage with /usage, for free; the email of that login. */
  usageLogin: boolean;
  usageEmail?: string;
  /** Its saved login goes into /login when it is switched to, for Remote Control (see loginCanMove). */
  usageLoginRemote: boolean;
  /** Its plan, as Claude Code saved it with the login (subscriptionType), where known. */
  plan?: string;
  usage?: {
    windows: Array<{ key: string; label: string; percent: number; resetsAt?: number }>;
    fetchedAt?: number;
    error?: string;
    retryAt?: number;
  };
}

function card(a: Account, s: ViewState): Card {
  const limited = isLimited(a, s.now);
  const u = s.usage[a.id];
  return {
    id: a.id,
    label: a.label,
    tokenHint: a.tokenHint,
    enabled: a.enabled,
    current: a.id === s.currentId,
    health: health(a, s.now),
    limitLabel: limited ? limitLabel(a.limitType) : undefined,
    limitType: limited ? a.limitType : undefined,
    limitedUntil: limited ? a.limitedUntil : undefined,
    windowMs: limited ? limitWindowMs(a.limitType) : undefined,
    authError: a.authError,
    checking: s.usageChecking.includes(a.id),
    login: !!a.login,
    loginActive: !!a.login && s.using === 'login',
    usageLogin: !!a.usageLogin,
    usageEmail: a.usageLogin?.email,
    usageLoginRemote: loginCanMove(a),
    plan: s.plans[a.id],
    usage: u
      ? {
          windows: liveWindows(u, s.now).map((w) => ({ ...w, label: usageLabel(w.key) })),
          fetchedAt: u.fetchedAt,
          error: u.error,
          retryAt: u.retryAt && u.retryAt > s.now ? u.retryAt : undefined,
        }
      : undefined,
  };
}

export type ViewMessage =
  | { type: 'ready' }
  | { type: 'command'; command: string; id?: string }
  | { type: 'move'; id: string; to: number }
  | { type: 'rename'; id: string; label: string }
  /** Renaming in place ended, with or without a new name. */
  | { type: 'renameEnd'; id: string }
  | { type: 'signIn'; action: 'open' | 'copy' | 'cancel' }
  /** The thresholds set in the view's Auto-switch thresholds popup. */
  | { type: 'switchAt'; five_hour?: number; seven_day?: number }
  /** The note of the last automatic switch was dismissed. */
  | { type: 'dismissSwitched' }
  /** The Telegram row, its bot menu and set-up popups: a TelegramAction, or 'paste' for the token box. */
  | { type: 'telegram'; action: string; token?: string; id?: string };

/** The commands the webview may run, by the short name it uses. */
const COMMANDS: Record<string, string> = {
  use: 'claudeAccounts.setCurrent',
  enable: 'claudeAccounts.enable',
  disable: 'claudeAccounts.disable',
  rename: 'claudeAccounts.rename',
  updateToken: 'claudeAccounts.updateToken',
  clearStatus: 'claudeAccounts.clearStatus',
  moveUp: 'claudeAccounts.moveUp',
  moveDown: 'claudeAccounts.moveDown',
  remove: 'claudeAccounts.remove',
  add: 'claudeAccounts.add',
  signIn: 'claudeAccounts.signIn',
  addWithToken: 'claudeAccounts.addWithToken',
  importCurrent: 'claudeAccounts.importCurrent',
  autoSwitchOn: 'claudeAccounts.enableAutoSwitch',
  autoSwitchOff: 'claudeAccounts.disableAutoSwitch',
  showLog: 'claudeAccounts.showLog',
  refreshUsage: 'claudeAccounts.refreshUsage',
  useLogin: 'claudeAccounts.useClaudeLogin',
  toggleLogin: 'claudeAccounts.toggleLoginAccount',
  usageSignIn: 'claudeAccounts.usageSignIn',
  usageSignOut: 'claudeAccounts.usageSignOut',
  loginForRemote: 'claudeAccounts.loginForRemote',
};

/** Add account with the way to get the token chosen in the view's Add account popup. */
const ADD_FROM: Record<string, string> = { addBrowser: 'openBrowser', addLink: 'copyLink', addPaste: 'paste' };

/** The account list in the side bar, drawn by media/view.js. */
export class AccountsView implements vscode.WebviewViewProvider {
  static readonly id = 'claudeAccounts.list';
  private view?: vscode.WebviewView;
  private lastSent = '';
  /** The new account being named in the view, and the name typed so far. */
  private naming?: { id: string; label?: string; done: () => void };

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly state: () => ViewState,
    /** Messages that are not plain commands: reordering, renaming in place and the sign-in banner. */
    private readonly onMessage: (m: Exclude<ViewMessage, { type: 'ready' } | { type: 'command' } | { type: 'renameEnd' } | { type: 'switchAt' }>) => void,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.lastSent = '';
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview, media);
    view.webview.onDidReceiveMessage((m: ViewMessage) => this.receive(m));
    view.onDidChangeVisibility(() => {
      if (view.visible) this.update(true);
      else this.naming?.done(); // a name typed later still arrives as a rename
    });
    view.onDidDispose(() => {
      if (this.view === view) this.view = undefined;
      this.naming?.done();
    });
  }

  /** The view is open and loaded, so a message to it arrives. */
  get visible(): boolean {
    return !!this.view?.visible;
  }

  /** Puts text from the clipboard into the Telegram set-up's token box. */
  pasteToken(text: string): void {
    void this.view?.webview.postMessage({ type: 'telegramPaste', text });
  }

  /** Turns the account's name in the view into a text box. False when the view is not open. */
  startRename(id: string): boolean {
    if (!this.view?.visible) return false;
    void this.view.webview.postMessage({ type: 'startRename', id });
    return true;
  }

  /**
   * Turns a new account's name in the view into a text box: empty, or holding suggested, selected. Resolves when naming
   * ends: with the name saved, or undefined when the default name was kept or the view closed. Undefined at once when the
   * view is not open. The name is saved by the rename message, as for any rename in place.
   */
  askName(id: string, suggested?: string): Promise<string | undefined> | undefined {
    const view = this.view;
    if (!view?.visible) return undefined;
    this.naming?.done();
    return new Promise((resolve) => {
      const n: { id: string; label?: string; done: () => void } = {
        id,
        done: () => {
          if (this.naming === n) this.naming = undefined;
          resolve(n.label);
        },
      };
      this.naming = n;
      void view.webview.postMessage({ type: 'startRename', id, fresh: true, suggested });
    });
  }

  /** Sends the state to the webview if it changed since the last time (or always, when forced). */
  update(force = false): void {
    if (!this.view) return;
    const s = this.state();
    const payload = {
      accounts: s.accounts.map((a) => card(a, s)),
      autoSwitch: s.autoSwitch,
      switchAt: s.switchAt,
      switched: s.switched
        ? { ...s.switched, windowLabel: s.switched.window ? usageLabel(s.switched.window) : null }
        : null,
      signIn: s.signIn ?? null,
      usageLoading: s.usageLoading,
      using: s.using,
      loginEmail: s.loginEmail ?? null,
      loginName: s.loginDisplayName ?? null,
      loginSignedOut: s.loginSignedOut,
      version: s.version,
      switching: s.switching ?? null,
      loginPlan: s.loginPlan ?? null,
      telegram: s.telegram ?? null,
      loginLimit: s.loginBlock
        ? {
            until: s.loginBlock.until,
            label: limitLabel(s.loginBlock.type),
            type: s.loginBlock.type ?? null,
            windowMs: limitWindowMs(s.loginBlock.type) ?? null,
          }
        : null,
    };
    const json = JSON.stringify(payload);
    if (!force && json === this.lastSent) return;
    this.lastSent = json;
    void this.view.webview.postMessage({ type: 'state', state: payload });
  }

  private receive(m: ViewMessage): void {
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'ready':
        this.update(true);
        return;
      case 'command': {
        if (m.command === 'settings') {
          void vscode.commands.executeCommand('workbench.action.openSettings', 'claudeAccounts');
          return;
        }
        if (Object.hasOwn(ADD_FROM, m.command)) {
          void vscode.commands.executeCommand('claudeAccounts.add', { source: ADD_FROM[m.command] });
          return;
        }
        const command = COMMANDS[m.command];
        if (command) void vscode.commands.executeCommand(command, typeof m.id === 'string' ? { id: m.id } : undefined);
        return;
      }
      case 'move':
        if (typeof m.id === 'string' && Number.isInteger(m.to)) this.onMessage(m);
        return;
      case 'rename':
        if (typeof m.id === 'string' && typeof m.label === 'string' && m.label.trim()) {
          if (this.naming?.id === m.id) this.naming.label = m.label.trim().slice(0, 100);
          this.onMessage(m);
        }
        return;
      case 'renameEnd':
        if (this.naming?.id === m.id) this.naming.done();
        return;
      case 'signIn':
        if (m.action === 'open' || m.action === 'copy' || m.action === 'cancel') this.onMessage(m);
        return;
      case 'switchAt': {
        const ok = (p: unknown): p is number => typeof p === 'number' && Number.isInteger(p) && p >= 1 && p <= 100;
        const arg = { five_hour: ok(m.five_hour) ? m.five_hour : undefined, seven_day: ok(m.seven_day) ? m.seven_day : undefined };
        if (arg.five_hour !== undefined || arg.seven_day !== undefined) void vscode.commands.executeCommand('claudeAccounts.setSwitchThresholds', arg);
        return;
      }
      case 'dismissSwitched':
        this.onMessage(m);
        return;
      case 'telegram':
        if (typeof m.action === 'string') {
          this.onMessage({
            type: 'telegram',
            action: m.action,
            token: typeof m.token === 'string' ? m.token.slice(0, 200) : undefined,
            id: typeof m.id === 'string' ? m.id : undefined,
          });
        }
        return;
    }
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'view.css'));
    const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'view.js'));
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; img-src ${webview.cspSource} data:; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${css}">
<title>Claude Accounts</title>
</head>
<body data-vscode-context='{"preventDefaultContextMenuItems": true}'>
<main id="app"></main>
<script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
  }
}
