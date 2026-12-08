import * as vscode from 'vscode';
import { sameTabSession, UNTITLED_TAB as UNTITLED } from './core';

/** Claude Code's session tabs are webview panels of this type. */
const PANEL_VIEW_TYPE = 'claudeVSCodePanel';
/** Claude Code's "Reopen Closed Session": resumes the session closed last, in a new claude process. */
const REOPEN = 'claude-vscode.reopenClosedSession';
/**
 * How long Claude Code may take to note a closed tab in its list of closed sessions. Reopened before that, it brings
 * back an older session, or, with none, the editor closed last.
 */
const SETTLE_MS = 300;
/**
 * How long a reopened session may take to show in VS Code's tab list: the list reaches extensions a moment after Claude
 * Code opens the tab. Looked at too early, the session seems not to come back.
 */
const APPEAR_MS = 3_000;
const APPEAR_POLL_MS = 100;

const isClaudeTab = (t: vscode.Tab) => t.input instanceof vscode.TabInputWebview && t.input.viewType.endsWith(PANEL_VIEW_TYPE);
const claudeTabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter(isClaudeTab);
/** A tab's title without marks in front of it (an unread dot) or the spaces Claude Code adds to tell equal titles apart. */
const title = (t: vscode.Tab) => t.label.replace(/^[^\p{L}\p{N}]+/u, '').trim();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Whether Claude Code's sessions can be restarted on their own here (reopenClaudeTabs): Claude Code offers Reopen Closed
 * Session, and opens its sessions in editor tabs. A session in the side bar is not a tab and cannot be closed from outside.
 */
export async function canReopenClaudeTabs(): Promise<boolean> {
  if (vscode.workspace.getConfiguration('claudeCode').get<string>('preferredLocation') === 'sidebar') return false;
  return (await vscode.commands.getCommands(true)).includes(REOPEN);
}

/** Runs Reopen Closed Session, and returns the Claude tabs it opened, once they show in the tab list (up to APPEAR_MS). */
async function reopenLast(): Promise<vscode.Tab[]> {
  const before = new Set(claudeTabs());
  await vscode.commands.executeCommand(REOPEN);
  const opened = () => claudeTabs().filter((t) => !before.has(t));
  for (let waited = 0; !opened().length && waited < APPEAR_MS; waited += APPEAR_POLL_MS) await sleep(APPEAR_POLL_MS);
  return opened();
}

/**
 * Restarts the Claude Code sessions open in editor tabs, and nothing else: each tab is closed, which ends its claude
 * process, then reopened with Reopen Closed Session, which resumes it in a new process started with the settings of now.
 * One tab at a time, so the session reopened is the one just closed (Claude Code keeps the last 10), after Claude Code
 * has noted it closed. If another session comes back, it is asked once more for the one closed, and the other is closed
 * again; a session that does not come back is logged, and nothing it reopened is closed. A tab still titled "Claude
 * Code" is skipped: it may hold no session to reopen. Focus goes back to the text editor that had it. Returns how many
 * were reopened.
 */
export async function reopenClaudeTabs(log: (msg: string) => void): Promise<number> {
  const active = vscode.window.activeTextEditor;
  let reopened = 0;
  for (const tab of claudeTabs()) {
    const name = title(tab);
    if (name === UNTITLED) continue;
    if (!(await vscode.window.tabGroups.close(tab, true))) {
      log(`Could not close the Claude tab "${name}": it keeps the old account until it restarts.`);
      continue;
    }
    await sleep(SETTLE_MS);
    const opened = await reopenLast();
    const mine = (t: vscode.Tab) => sameTabSession(title(t), name);
    if (!opened.some(mine)) {
      // Claude Code had not noted the close yet, and brought back an older session (or none): the closed one is next.
      await sleep(SETTLE_MS);
      opened.push(...(await reopenLast()));
    }
    const others = opened.filter((t) => !mine(t));
    const titles = others.map((t) => `"${title(t)}"`).join(', ');
    if (!opened.some(mine)) {
      log(`"${name}" did not come back${titles ? `; Claude Code reopened ${titles} instead` : ''}. Use Claude Code's Reopen Closed Session to get it back.`);
      continue;
    }
    reopened++;
    if (others.length) {
      // Sessions closed before, brought back by mistake: closed again, they go back on Claude Code's list.
      log(`Reopening "${name}" also brought back ${titles}; closed again.`);
      await vscode.window.tabGroups.close(others, true);
    }
  }
  if (active && !active.document.isClosed) {
    await vscode.window.showTextDocument(active.document, { viewColumn: active.viewColumn, preserveFocus: false });
  }
  return reopened;
}
