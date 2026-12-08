import type * as vscode from 'vscode';
import { TOKEN_VAR } from './core';

/** What TerminalToken needs of vscode.EnvironmentVariableCollection, so tests can pass a stand-in. */
export interface EnvCollection {
  persistent: boolean;
  description: string | vscode.MarkdownString | undefined;
  replace(variable: string, value: string): void;
  delete(variable: string): void;
}

/**
 * Puts the token new Claude sessions get into the environment of VS Code's integrated terminals, through the extension's
 * environment variable collection, so `claude` run there uses the same account. Terminals opened afterwards get it;
 * VS Code marks the ones already open as needing a relaunch. Without a token (Claude Code's own login) the variable is
 * taken out again, and claude in a terminal uses its own login.
 *
 * The collection is not persistent: it is set again at every start from the setting, and VS Code never writes the
 * token into its own storage.
 */
export class TerminalToken {
  /** What was last given to the collection. undefined token: nothing set. */
  private applied?: { token: string | undefined; label: string | undefined };

  constructor(private readonly env: EnvCollection) {
    env.persistent = false;
  }

  /**
   * Sets the token terminals get, or takes it out (undefined). label names the account in the terminal's hover, never the
   * token. Returns whether the token changed: a new label alone only updates the hover.
   */
  set(token: string | undefined, label?: string): boolean {
    const name = token ? label : undefined;
    if (this.applied && this.applied.token === token && this.applied.label === name) return false;
    const tokenChanged = !this.applied || this.applied.token !== token;
    this.applied = { token, label: name };
    if (token) {
      if (tokenChanged) this.env.replace(TOKEN_VAR, token);
      this.env.description = `Claude Auto Switcher: \`${TOKEN_VAR}\` of ${name ? `"${name}"` : 'the account in use'}, so \`claude\` here uses it too.`;
    } else {
      this.env.delete(TOKEN_VAR);
      this.env.description = undefined;
    }
    return tokenChanged;
  }
}
