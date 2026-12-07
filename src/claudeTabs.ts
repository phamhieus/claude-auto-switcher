import * as vscode from 'vscode';

/** Claude Code's session tabs are webview panels of this type. */
const PANEL_VIEW_TYPE = 'claudeVSCodePanel';
/** Claude Code's "Reopen Closed Session": resumes the session closed last, in a new claude process. */
const REOPEN = 'claude-vscode.reopenClosedSession';
/** The title Claude Code gives a tab whose session has no title yet, such as a new session. */
const UNTITLED = 'Claude Code';

const isClaudeTab = (t: vscode.Tab) => t.input instanceof vscode.TabInputWebview && t.input.viewType.endsWith(PANEL_VIEW_TYPE);
const claudeTabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter(isClaudeTab);
/** A tab's title without marks in front of it (an unread dot) or the spaces Claude Code adds to tell equal titles apart. */
const title = (t: vscode.Tab) => t.label.replace(/^[^\p{L}\p{N}]+/u, '').trim();

/**
 * Whether Claude Code's sessions can be restarted on their own here (reopenClaudeTabs): Claude Code offers Reopen Closed
 * Session, and opens its sessions in editor tabs. A session in the side bar is not a tab and cannot be closed from outside.
 */
export async function canReopenClaudeTabs(): Promise<boolean> {
  if (vscode.workspace.getConfiguration('claudeCode').get<string>('preferredLocation') === 'sidebar') return false;
  return (await vscode.commands.getCommands(true)).includes(REOPEN);
}

/**
 * Restarts the Claude Code sessions open in editor tabs, and nothing else: each tab is closed, which ends its claude
 * process, then reopened with Reopen Closed Session, which resumes it in a new process started with the settings of now.
 * One tab at a time, so the session reopened is always the one just closed (Claude Code keeps the last 10). A tab still
 * titled "Claude Code" is skipped: it has no session to reopen, and Claude Code restarts the process it started ahead for
 * it by itself when the settings change. Focus goes back to the text editor that had it. Returns how many were reopened.
 */
export async function reopenClaudeTabs(log: (msg: string) => void): Promise<number> {
  const active = vscode.window.activeTextEditor;
  let reopened = 0;
  for (const tab of claudeTabs()) {
    const name = title(tab);
    if (name === UNTITLED) continue;
    const before = new Set(claudeTabs());
    if (!(await vscode.window.tabGroups.close(tab, true))) {
      log(`Could not close the Claude tab "${name}": it keeps the old account until it restarts.`);
      continue;
    }
    await vscode.commands.executeCommand(REOPEN);
    const opened = claudeTabs().filter((t) => !before.has(t));
    const other = opened.filter((t) => title(t) !== name);
    if (other.length) {
      // Claude Code had not kept the session closed: it reopened an older one. Closed again, it goes back on its list.
      log(`Reopening "${name}" brought back another session; it was closed again.`);
      await vscode.window.tabGroups.close(other, true);
    }
    if (opened.length > other.length) reopened++;
  }
  if (active && !active.document.isClosed) {
    await vscode.window.showTextDocument(active.document, { viewColumn: active.viewColumn, preserveFocus: false });
  }
  return reopened;
}
