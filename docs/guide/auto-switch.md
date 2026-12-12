# Auto-switch

When the account in use runs out of usage, the extension moves to the next ready account, and your open chats carry on there.

## When it switches

| What happens | Setting (on by default unless noted) |
| --- | --- |
| The account hits its 5-hour or weekly limit | `claudeAccounts.autoSwitch` |
| Claude Code rejects the account's token | `claudeAccounts.switchOnAuthError` |
| The account reaches a percent of its usage you choose | `claudeAccounts.switchAtPercent` (off by default) |

The extension notices a limit by reading Claude Code's transcripts: when a chat reports a limit, that account is marked out of usage until its reset time. If the reset time is unknown, it stays marked for an hour (`claudeAccounts.fallbackCooldownMinutes`).

## Which account it picks

The next **ready** account in the list, from top to bottom. It skips accounts that are out of usage, have a rejected token, or are disabled. Drag the rows to change the order.

With `claudeAccounts.switchAtPercent` set, it picks the next account whose usage, read in the last 30 minutes, is under that percent.

## Switching back

When an account gets its usage back while the one in use is still blocked, the extension switches to it (`claudeAccounts.switchBackWhenReset`).

## What happens to your chats

Claude Code reads the account only when a chat starts, so open chats must restart to use the new account. By default (`claudeAccounts.afterSwitch: restartExtensions`):

1. New chats use the new account at once.
2. The extension waits until no Claude chat is in the middle of an answer. Meanwhile **Switch queued** shows (in the window where you switched, and in the status bar of the others).
3. Every VS Code window restarts its extensions. The window, editors and terminals stay open.
4. Claude Code reopens all chats on the new account, including chats in the side bar and unnamed tabs.

**A chat cut off by the limit carries on by itself**, without you typing "continue". This needs `claudeCode.continueAfterReload` on, and works within an hour of the stop, at most twice per chat.

Prefer another way? Set `claudeAccounts.afterSwitch`:

| Value | After a switch |
| --- | --- |
| `restartExtensions` (default) | Restart extensions in every window once Claude is idle |
| `restartClaude` | Reopen named Claude tabs first; restart extensions only when needed |
| `reloadWindow` | Reload the whole window |
| `notify` | Only tell you |
| `none` | Do nothing |

## Terminals

`claude` run in VS Code's terminals uses the account in use too (`claudeAccounts.useInTerminals`). New terminals get it at once. VS Code offers to relaunch terminals that were already open.

## Switching by hand

- Click **Use** on an account, or double-click it.
- Click the status bar item and pick an account.
- `Ctrl+Alt+]` for the next account, `Ctrl+Alt+[` for the previous one.

Hand switches reload open chats the same way. If you pick an account that is past `switchAtPercent`, it is kept until its usage windows reset.

## Turning it off

Turn off the **Auto-switch** switch in the view, or set `claudeAccounts.autoSwitch` to `false`. When the account then runs out, a message offers **Switch Account** and **Turn On Auto-Switch**.

## If something goes wrong

- **Still out of usage after a switch:** that chat started on the old account. Wait for **Switch queued** to go away; the chat restarts then. **Log** names the chat it waits for. A chat in another tool keeps the old account: start a new chat.
- **A chat stopped by the limit did not carry on:** check that `claudeCode.continueAfterReload` is on, or type "continue" in the chat.
- **A Claude tab went missing:** run **Claude Code: Reopen Closed Session**. **Log** names the tab.
- **`claude` in a terminal uses the old account:** that terminal was open before the switch. Relaunch it from the warning on its tab, or open a new one.
- **Why did it switch?** Open **Log** at the bottom of the view.
