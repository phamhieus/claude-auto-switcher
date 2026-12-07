# Claude Auto Switcher

A VS Code extension that keeps several Claude Code accounts, lets you pick the one in use, and switches to the next account automatically when one hits its usage limit.

## How it works

- Each account is a long-lived token (`sk-ant-oat01-…`, valid for one year) made by `claude setup-token`.
- Tokens are stored in VS Code SecretStorage (encrypted). The account list lives in the extension's global state.
- The account in use is the one whose token is in the `claudeCode.environmentVariables` setting, as `CLAUDE_CODE_OAUTH_TOKEN`. The Claude Code extension reads that setting each time it starts a session. Note that this setting is plain text in your user `settings.json`.
- Switching accounts replaces the token in that setting. **Open Claude sessions keep the old token** until you start a new chat or reload the window.
- The extension watches Claude Code transcripts (`~/.claude/projects/**/*.jsonl`). When a session reports `You've hit your … limit`, it marks that account as limited until the reset time Claude gave, then switches to the next enabled account that has usage left.
- When the reset time passes, the account is ready again. If the account in use is still blocked, the extension switches to the account that just came back.

## Remote Control

Remote Control (`/remote-control` in Claude Code) does not work with the accounts in this list. A `claude setup-token` token only has the `user:inference` scope, and Claude Code refuses it with *Remote Control requires a full-scope login token*. It also takes priority over the account you signed in to with `/login`.

After each switch to an account token, the notification says that Remote Control does not work with it and has a **Use Claude Code Login** button; the status bar tooltip says it too. If **Enable Remote Control for all sessions** is on in Claude Code, every new chat on an account token shows a Remote Control error: turn that option off, or use the login.

To use Remote Control, choose **Use Claude Code Login (for Remote Control)**: the link under the account in use, the item in the status bar quick pick, or the Command Palette. It removes `CLAUDE_CODE_OAUTH_TOKEN` from `claudeCode.environmentVariables` and keeps your other variables, so new sessions use Claude Code's own login. **Use** on the account linked to the login does the same (see [The /login account is also in the list](#the-login-account-is-also-in-the-list)). If Claude asks you to sign in, run `/login`. Chats already open keep the old account until you start a new chat or reload the window.

While the login is in use, the status bar shows `Claude login`, and the view shows the name and email the login signs in with. The extension reads it from Claude Code's global config (`~/.claude.json`, or `.claude.json` in `CLAUDE_CONFIG_DIR`), on this machine only. If nobody is signed in, the view says so: run `/login` in a Claude chat. Pick an account to switch back to a token. With auto-switch on, a usage limit hit by the login's sessions still switches to the next ready account, and Remote Control stops working until the login is back.

### When the login runs out of usage

- The extension remembers the limit the login's sessions reported and its reset time, like it does for an account.
- When that time passes and the account in use is still blocked, the extension switches back to the login (with `claudeAccounts.switchBackWhenReset` and auto-switch on), so Remote Control works again. Otherwise it only tells you the login has usage again.
- **Mark Out of Usage & Switch** also works while the login is in use.

### The /login account is also in the list

Claude Code holds one `/login` at a time. If that Claude account is also in the list (as a `setup-token` token), the two share one usage quota. The extension knows the login's email, but not the email of a `setup-token` token: the token cannot read the account's profile, and `claude setup-token` does not show it. So it links them in one of two ways:

- **On its own**, when exactly one account is named with the login's email (case ignored). Naming accounts by email is the easy way.
- **After asking you**, when no account is named with the email but exactly one is named with the login's name (its display name or full name). Accounts of one person often share a name, so the extension asks whether they are the same Claude account, once for each login and account.
- **By hand**: open the account's **⋯** menu and choose **This is my /login account** (Command Palette: **Link or Unlink the /login Account…**). Unless the account is named with the login's email, the extension first shows the name and email the login signs in with and asks whether it is the same account.

Linking does not change which account the login signs in to: that is the account you chose with `/login`. To use another account through the login (for Remote Control), run `/login` in a Claude chat and sign in to it.

The row then shows a `/login` tag. Once they are linked:

- Using the linked account means using the login. **Use** on it (and a double-click, Enter, the quick pick or an automatic switch to it) removes the token from `claudeCode.environmentVariables` instead of writing the account's token, so Remote Control works. While the login is in use, the row says **In use** and has no **Use** button. If nobody is signed in to Claude Code, **Use** writes the token as for any other account.
- If you link the account whose token is in use, new sessions move to the login right away. If its token ends up in use another way, the top of the view says that Remote Control does not work on it and offers the login.
- A limit on one counts for both. When the login runs out, auto-switch skips the linked account and goes to the next one, so you don't land on a token that is already out of usage. A token that Claude Code rejected does not stop **Use** on the linked account, since the token is not used.
- While the login is in use, the top of the view and the status bar show the linked account's usage.
- When both come back, the extension switches back to the login, not to the linked account's token.

Only one account can be linked. Choose **Unlink from /login** in its menu to undo it; the extension then stops linking an account to that login on its own.

When you sign in to another Claude account with `/login`, the extension notices (the account id in Claude Code's config changes): it unlinks the old account, forgets the old login's usage limit, and links the account named with the new email, if there is one.

## The Accounts view

Open **Claude Accounts** in the activity bar.

- **In use** at the top: the account in use (a dot on its avatar shows its status), its usage (5-hour and weekly, in percent, with a countdown to each window's reset), and a countdown bar when it is limited.
- **Auto-switch** switch, below that. Turn it off to get a prompt with a **Switch Account** button instead of an automatic switch. When it is off, the status bar item shows a crossed-out sync icon.
- **Account rows**, one per account, in priority order. The line under each name shows its usage (`5h 62% · 7d 24%`), or why it can't be used: limited (with a countdown to its reset), token rejected, or off. The refresh button above the rows checks usage again.
- **Add account**, below the rows. It opens the ways to add an account right under it.
  - Hover a row and click **Use** to switch to it, or double-click the row.
  - Drag a row to change its priority. Auto-switch tries accounts in this order.
  - The **⋯** button, or a right-click, opens: Use this account, Rename, Update token, This is my /login account (or Unlink from /login), Enable/Disable, Clear limit or error, Move up/down, Remove.
  - **Rename** turns the name into a text box right there: Enter saves, Escape cancels, clicking elsewhere saves.
  - Confirmations, such as **Remove**, open as a dialog in the middle of the window.
  - Keyboard: arrow keys move between rows, Alt+Up/Down reorders, Enter uses, F2 renames, Delete removes, Shift+F10 opens the menu.
- **Settings** and **Log** links at the bottom, with the extension's version on the right.

The view follows your color theme (dark, light and high contrast).

The status bar item `Claude 38% 2h 10m` shows the usage of the account in use, from the last usage check: the percent used of the window closest to its limit (5-hour or weekly), then the time until that window resets. Hover it to see which account and which window. It turns yellow at 90%. Click it for a quick pick of the accounts, with Add Account and the auto-switch toggle.

## Keyboard shortcuts

| Keys | Command | What it does |
| --- | --- | --- |
| `Ctrl+Alt+[` | Claude Accounts: Switch to Previous Account | Uses the account above the current one in the list |
| `Ctrl+Alt+]` | Claude Accounts: Switch to Next Account | Uses the account below the current one in the list |

- Both shortcuts wrap around the list. They skip accounts that are limited, disabled or have a rejected token. To use one of those anyway, pick it from the status bar quick pick.
- VS Code has no default binding for these keys. Arrow-key combinations were left alone: `Ctrl+Alt`, `Shift+Alt`, `Ctrl+Shift` and `Ctrl+Shift+Alt` with Up/Down already add cursors, copy lines, extend or column-select. `Win+Shift+Up/Down` never reach VS Code on Windows, which uses them to resize the window.
- When the terminal has focus, the terminal gets the keys. To switch from there, add `claudeAccounts.switchNext` and `claudeAccounts.switchPrevious` to `terminal.integrated.commandsToSkipShell`.
- On keyboard layouts where `Ctrl+Alt` acts as AltGr and `AltGr+[` types a character, rebind the keys.
- The switch behaves like any other: `claudeAccounts.afterSwitch` decides between a notification, a window reload or nothing.
- To change the keys, open **Keyboard Shortcuts** (`Ctrl+K Ctrl+S`) and search for `claudeAccounts.switch`.

## Usage

To see how much of each account's 5-hour and weekly windows is used, the extension runs Claude Code once per account: `claude -p` with the account's token, for one tiny Haiku request (no tools, no hooks or plugins, no saved session). Claude Code reports the windows it reads from the answer's rate-limit headers, the same check Claude Code makes for its own quota. The token is passed to the `claude` process in its environment, never on its command line.

- Each check uses a few tokens of the account's quota and takes a few seconds. On an account that has not been used for a while, it also starts the 5-hour window.
- The focused window checks every account that has not been checked for 10 minutes, one account at a time. The refresh button checks again at once.
- The last reading is kept, so it shows right after a reload, and the bars turn amber from 70% and red from 90%.
- Why not Anthropic's usage endpoint (`/api/oauth/usage`, what Claude Code's `/usage` reads)? It needs the `user:profile` scope, and tokens from `claude setup-token` only have `user:inference`, so it refuses them.

## Adding an account

1. Click **Add account** (or **Sign in with browser** when the list is empty), then choose in the list that opens under it:
   - **Sign in with browser**: when your browser is signed in to the account you want to add, or to no account.
   - **Copy sign-in link**: when your browser is signed in to another account. Paste the link into a private window or another browser profile.
   - **Paste a token** (under **Add account** only): see below.
2. Sign in to **the account you want to add** and click **Authorize**. While you sign in, the view shows **Open browser**, **Copy link** and a way to cancel (a banner above the list, or the whole view while the list is empty).
3. The extension picks up the token and the new account shows in the list, with an empty box in place of its name: type a name (the account email is a good choice) and press Enter. Escape, or leaving the box empty, keeps the default name (`Account 3`). When the Accounts view is closed, for example when you add from the Command Palette, the name is asked at the top of the window instead.

Behind the scenes the extension runs `claude setup-token` out of sight (Windows: under `conhost --headless`; macOS and Linux: under `script`) and reads the token from its screen. The token stays in memory until it is saved to SecretStorage, and the log never shows it. If sign-in fails, the error has a **Run in Terminal** button for the manual way: run `claude setup-token`, copy the token, then use **Paste a token**.

Other ways to add an account:

- **Paste a token** (in the **Add account** list, or the Command Palette): a token you already made with `claude setup-token`.
- **Import the Token in Use** (Command Palette): the token already in `claudeCode.environmentVariables`.

When a token is rejected or about to expire, open the account's **⋯** menu, choose **Update token…** and sign in again.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `claudeAccounts.autoSwitch` | `true` | Switch accounts when the one in use hits a usage limit (the Auto-switch switch changes this) |
| `claudeAccounts.switchOnAuthError` | `true` | Switch accounts when Claude Code rejects the token in use |
| `claudeAccounts.switchBackWhenReset` | `true` | Switch to an account that just got its usage back when the one in use is still blocked. Claude Code's own login counts as one |
| `claudeAccounts.afterSwitch` | `notify` | `notify`: a notification with New Chat and Reload Window. `reloadWindow`: reload at once. `none`: nothing |
| `claudeAccounts.fallbackCooldownMinutes` | `60` | Minutes to block an account when the reset time is unknown |
| `claudeAccounts.projectsDir` | (found automatically) | Folder of Claude Code transcripts |

## Known limits

- It only affects Claude Code sessions run by the VS Code extension, which reads `claudeCode.environmentVariables`. Claude running in a separate terminal is not affected.
- Remote Control works only on Claude Code's own login, not with an account from the list (see [Remote Control](#remote-control)).
- Each session is tied to the account in use when the extension first sees its transcript. If you reopen an old chat (one active in the last 6 hours) after switching, without reloading the window, a limit error from that chat may be blamed on the old account. Reloading the window after a switch is the safest choice.
- With several VS Code windows open, only the window that has the session's folder open reacts to that session's errors.
- Browser sign-in needs the `claude` command on your PATH, and the browser must run on the same machine, because the sign-in page reports back to `localhost`. With VS Code Remote, use the manual way. The macOS and Linux path (`script`) follows its documentation and has not been tried yet.
- When you run `claude setup-token` yourself, use a tall terminal. If its screen is taller than the terminal, `claude` draws only the bottom rows, and in a short terminal panel the token line is never printed. **Run in Terminal** opens the terminal in the editor area for this reason. Browser sign-in is not affected: it uses a hidden 200×60 console.
- The token is read from the `claude setup-token` screen. If a later Claude Code release changes the text on that screen, sign-in reports an error and you can use the manual way.

## Development

```bash
npm install
npm test          # compile and run the unit tests
npm run package   # build claude-auto-switcher.vsix
code --install-extension claude-auto-switcher.vsix
```
