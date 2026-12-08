import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { Account, tokenHint } from './core';

const LIST_KEY = 'claudeAccounts.accounts';
const secretKey = (id: string) => `claudeAccounts.token.${id}`;

/**
 * Account metadata lives in globalState; tokens live in SecretStorage (encrypted by VS Code).
 * Every write goes through one queue so concurrent updates cannot overwrite each other.
 */
export class AccountStore implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly ctx: vscode.ExtensionContext) {}

  dispose(): void {
    this.changed.dispose();
  }

  list(): Account[] {
    return (this.ctx.globalState.get<Account[]>(LIST_KEY) ?? []).map((a) => ({ ...a }));
  }

  get(id: string): Account | undefined {
    return this.list().find((a) => a.id === id);
  }

  getToken(id: string): Thenable<string | undefined> {
    return this.ctx.secrets.get(secretKey(id));
  }

  async findByToken(token: string | undefined): Promise<Account | undefined> {
    if (!token) return undefined;
    for (const a of this.list()) {
      if ((await this.getToken(a.id)) === token) return a;
    }
    return undefined;
  }

  /**
   * Adds an account. Without a token, it is used through the saved login given in init (see Account.tokenHint).
   * init.id: the id chosen before, when the account's login folder (named after it) was made first.
   */
  add(label: string, token: string | undefined, init: { id?: string; usageLogin?: Account['usageLogin'] } = {}): Promise<Account> {
    return this.mutate(async (list) => {
      const account: Account = {
        id: init.id ?? crypto.randomUUID(),
        label,
        enabled: true,
        tokenHint: token ? tokenHint(token) : '',
        addedAt: Date.now(),
        ...(init.usageLogin ? { usageLogin: init.usageLogin } : {}),
      };
      if (token) await this.ctx.secrets.store(secretKey(account.id), token);
      list.push(account);
      return account;
    });
  }

  setToken(id: string, token: string): Promise<void> {
    return this.mutate(async (list) => {
      const a = list.find((x) => x.id === id);
      if (!a) return;
      await this.ctx.secrets.store(secretKey(id), token);
      a.tokenHint = tokenHint(token);
      delete a.authFailedAt;
      delete a.authError;
    });
  }

  update(id: string, patch: (a: Account) => void): Promise<void> {
    return this.mutate(async (list) => {
      const a = list.find((x) => x.id === id);
      if (a) patch(a);
    });
  }

  remove(id: string): Promise<void> {
    return this.mutate(async (list) => {
      const i = list.findIndex((x) => x.id === id);
      if (i >= 0) list.splice(i, 1);
      await this.ctx.secrets.delete(secretKey(id));
    });
  }

  move(id: string, delta: number): Promise<void> {
    return this.mutate(async (list) => {
      const i = list.findIndex((x) => x.id === id);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
    });
  }

  /** Marks the account that Claude Code's own login (/login) signs in to; undefined clears the mark. At most one account has it. */
  setLoginAccount(id: string | undefined): Promise<void> {
    return this.mutate(async (list) => {
      for (const a of list) {
        if (a.id === id) a.login = true;
        else delete a.login;
      }
    });
  }

  /** Puts the account at position index (0 = first choice). */
  moveTo(id: string, index: number): Promise<void> {
    return this.mutate(async (list) => {
      const i = list.findIndex((x) => x.id === id);
      if (i < 0) return;
      const [a] = list.splice(i, 1);
      list.splice(Math.max(0, Math.min(index, list.length)), 0, a);
    });
  }

  private mutate<T>(fn: (list: Account[]) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const list = this.list();
      const result = await fn(list);
      await this.ctx.globalState.update(LIST_KEY, list);
      this.changed.fire();
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
