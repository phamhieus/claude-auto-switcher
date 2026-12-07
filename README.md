# Claude Auto Switcher

Keep several Claude Code accounts in VS Code, see how much usage each one has left, and switch to the next account automatically when the one in use hits its usage limit.

![The Accounts view: the account in use with its 5-hour and weekly usage, the auto-switch toggle, the list of accounts, and the Add account menu](docs/images/overview.png)

> Claude Auto Switcher is an independent, unofficial extension. It is not made by or affiliated with Anthropic.

## Why

Claude Code plans have two usage windows: a 5-hour window and a weekly window. When the account you are using runs out, Claude Code stops answering until the window resets, often hours later. If you have more than one account, for example a personal one and a work one, you could keep working on another account. Doing that by hand means making a token, pasting it into your settings, and remembering which account is out until when.

This extension does that for you:

- It keeps the list of your accounts and their tokens, stored encrypted.
- It shows how much of each account's 5-hour and weekly windows is used, and when each window resets.
- It notices when a Claude Code session hits a usage limit or has its token rejected, marks that account, and moves new sessions to the next account that still has usage.
- It moves you back when an account gets its usage back, if the one in use is still blocked.

## Contents

- [Requirements](#requirements)
- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [The Accounts view](#the-accounts-view)
- [The status bar](#the-status-bar)
- [Adding an account](#adding-an-account)
- [When an account runs out of usage](#when-an-account-runs-out-of-usage)
- [Usage checks](#usage-checks)
- [Remote Control and Claude Code's own login](#remote-control-and-claude-codes-own-login)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Commands](#commands)
- [Settings](#settings)
- [Privacy and security](#privacy-and-security)
- [Troubleshooting](#troubleshooting)
- [Known limits](#known-limits)
- [Development](#development)

## Requirements

- **VS Code 1.94** or later.
- **The Claude Code extension for VS Code.** Claude Auto Switcher changes which account the Claude Code extension's sessions use. It does not affect `claude` run in a separate terminal (see [Known limits](#known-limits)).
- **The `claude` command on your PATH.** Browser sign-in runs `claude setup-token`, and usage checks run `claude -p`. Without it you can still add accounts by pasting tokens, but usage figures will not show.
- **One Claude account per entry,** each able to sign in to Claude Code.

## Quick start

<img src="docs/images/first-run.png" width="340" align="right" alt="The Accounts view before any account is added: No accounts yet, with a Sign in with browser button">

1. Install the extension and open **Claude Accounts** from the activity bar (the icon with two turning arrows).
2. Click **Sign in with browser**. Your browser opens Claude's sign-in page. Sign in to the account you want to add and click **Authorize**.
3. The new account appears in the list with an empty name box. Type a name, for example the account's email, and press Enter.
4. Repeat for every account you want to use. Drag the rows to set the order: auto-switch tries accounts from top to bottom.
5. Click **Use** on the account you want to start with. Claude chats restart on that account as soon as none of them is in the middle of an answer.

From then on, when that account runs out of usage, the extension switches to the next ready account on its own, without asking, and your chats continue on the new account.

<br clear="right">

## How it works

**Each account is a long-lived token.** `claude setup-token` makes an OAuth token (`sk-ant-oat01-…`) that is valid for one year. The extension keeps one per account in VS Code's SecretStorage, which your operating system encrypts (Windows Credential Manager, macOS Keychain, or the Secret Service on Linux). The list of accounts, with names, order and status, is kept in the extension's global state.

**The account in use is the token in `claudeCode.environmentVariables`.** The Claude Code extension reads that setting every time it starts a session and passes the variables to Claude Code. When the setting contains `CLAUDE_CODE_OAUTH_TOKEN`, Claude Code uses that token instead of the account you signed in to with `/login`. Switching accounts means writing another account's token into that setting. Your other variables in that setting are kept.

> **Note:** `claudeCode.environmentVariables` is a normal setting, so the token in use is stored as plain text in your user `settings.json`. The other tokens stay in SecretStorage.

**Open chats keep the token they started with.** A Claude Code session reads the setting once, when it starts. After a switch, chats that are already open still use the old account until they restart. So by default, after each switch, every VS Code window restarts its extensions, without a notification, as soon as no Claude session in that window is in the middle of a turn. Claude Code then reopens its sessions, which run with the new token; the window, editors and terminals stay as they are. To be asked instead, set `claudeAccounts.afterSwitch` to `notify`: a notification then offers **New Chat** and **Reload Window**.

**A restart waits for Claude to finish.** A window does not restart while one of its Claude sessions is working: after your prompt, while a tool runs or waits for your permission, while a subagent runs. The extension reads this from the end of each transcript and checks again every 5 seconds. A session that wrote nothing for 15 minutes is not waited for: it was closed, or it crashed mid-turn.

**Limits are noticed in the transcripts.** Claude Code writes every session to a transcript file under `~/.claude/projects/` (or `CLAUDE_CONFIG_DIR/projects`). The extension watches those files. When a session records an API error saying the usage limit was reached (`You've hit your … limit`), the extension:

1. works out which account that session belongs to: the account that was in use when the session started,
2. marks that account as limited until the reset time Claude Code reported, or for `claudeAccounts.fallbackCooldownMinutes` when there is none,
3. if that account is the one in use, writes the token of the next enabled account that has usage left.

A rejected token (`authentication_failed`) is handled the same way: the account is marked **Token rejected** and, with `claudeAccounts.switchOnAuthError` on, the extension switches away from it.

**Accounts come back on their own.** Every 30 seconds the extension looks for limits that have expired. When one has, that account is ready again. If the account in use is still blocked at that point, the extension switches to the account that just came back (`claudeAccounts.switchBackWhenReset`).

## The Accounts view

<img src="docs/images/accounts-view.png" width="340" align="right" alt="The Accounts view: the account in use at the top with its usage, the Auto-switch toggle, and four accounts: in use, ready, limited with a countdown, and turned off">

Open **Claude Accounts** in the activity bar. From top to bottom:

**The account in use.** Its name, with a dot on its avatar that shows its status. Under it are large figures for the 5-hour and weekly windows: the percent used, a bar, and a countdown to the reset. The bars turn amber from 70% and red from 90%. When the account is limited, a countdown bar shows how far along the wait is. When its token was rejected, the reason is shown here.

**Use Claude Code login for Remote Control.** A link that moves new sessions to the account you signed in to with `/login`. See [Remote Control](#remote-control-and-claude-codes-own-login).

**Auto-switch.** A toggle, with the number of accounts ready to take over. When it is off, the extension asks before switching (a notification with a **Switch Account** button) instead of switching on its own, and the status bar item shows a crossed-out sync icon.

**Accounts.** One row per account, in priority order, with the time of the last usage check and a refresh button. The line under each name shows:

- its usage, such as `5h 38% · 7d 24%`, when it is ready,
- the limit and a countdown, such as `5-hour limit · back in 1h 25m`, when it is limited,
- `Token rejected · update it from ⋯` when Claude Code refused its token,
- `Off` when you disabled it, so auto-switch skips it.

**Add account**, below the rows, opens the ways to add an account (see [Adding an account](#adding-an-account)).

**Settings** and **Log** at the bottom, with the extension's version. Log opens the extension's output channel, which records every switch and why it happened. Tokens never appear in it.

<br clear="right">

### Working with the rows

<img src="docs/images/account-menu.png" width="340" align="right" alt="The ⋯ menu of an account: Use this account, Rename, Update token, This is my /login account, Disable, Move up, Move down, Remove">

- **Use an account:** hover its row and click **Use**, or double-click the row.
- **Change the order:** drag a row. Auto-switch tries accounts from top to bottom, starting below the one in use.
- **More actions:** the **⋯** button, or a right-click, opens a menu:
  - **Use this account**
  - **Rename…** turns the name into a text box right there. Enter saves, Escape cancels, clicking elsewhere saves. Each account needs its own name (case ignored): a name another account has turns the box red, says which account has it, and is not saved.
  - **Update token…** signs in again for that account. Use it when the token was rejected or is about to expire.
  - **This is my /login account** (or **Unlink from /login**). See [The /login account is also in the list](#the-login-account-is-also-in-the-list).
  - **Check usage for free (sign in)…** (or **Stop free usage checks**). See [Free usage checks with /usage](#free-usage-checks-with-usage).
  - **Enable** or **Disable**. A disabled account is never switched to automatically.
  - **Clear limit or error** removes a usage limit or a token error you know is no longer true.
  - **Move up**, **Move down**
  - **Remove…** asks first, in a dialog in the middle of the window.
- **Keyboard:** the arrow keys move between rows, Alt+Up and Alt+Down reorder, Enter uses the account, F2 renames, Delete removes, and Shift+F10 opens the menu.

<br clear="right">

### Light, dark and high contrast

The view takes its colors from your VS Code theme, so it fits dark, light and high-contrast themes. One warm accent marks the account in use.

![The Accounts view in a dark theme and in a light theme](docs/images/themes.png)

## The status bar

The status bar item shows the account in use at a glance, for example `Claude 38% 2h 10m`: the percent used of the window closest to its limit (5-hour or weekly), then the time until that window resets. It comes from the last usage check.

- Hover it to see which account is in use, which window the figure is for, and the state of every account.
- It turns yellow from 90%, and when the account in use is limited or its token was rejected.
- While Claude Code's own login is in use it reads `Claude login`.
- With auto-switch off, it adds a crossed-out sync icon.
- Click it for a quick pick of all accounts, with **Add Account**, **Use Claude Code Login** and the auto-switch toggle.

## Adding an account

<img src="docs/images/add-account.png" width="340" align="right" alt="The Add account menu: Sign in with browser, Copy sign-in link, Paste a token">

Click **Add account** below the list (or **Sign in with browser** when the list is empty). A menu opens right under the button:

- **Sign in with browser:** when your browser is signed in to the account you want to add, or to no account. The extension opens Claude's sign-in page in your default browser.
- **Copy sign-in link:** when your browser is signed in to a *different* account. The link is copied: paste it into a private window or another browser profile, so you sign in to the right account.
- **Paste a token:** a token you already made yourself with `claude setup-token`.

<br clear="right">

<img src="docs/images/sign-in.png" width="340" align="right" alt="Signing in: Add Claude Account, with Open browser and Copy link buttons and a Cancel link">

While you sign in, the view shows **Open browser**, **Copy link** and **Cancel**: across the whole view while the list is empty, or as a banner above the list otherwise. Sign in to **the account you want to add** and click **Authorize**. Sign-in gives up after 10 minutes.

When the token arrives, the new account appears in the list with a box in place of its name. Type a name and press Enter. The account's email is a good name: the extension uses it to recognize the account you signed in to with `/login`. Escape, or leaving the box empty, keeps the default name (`Account 3`, the next number no account uses). When the view is closed, for example when you add an account from the Command Palette, the name is asked at the top of the window instead.

- The box holds your `/login` email, selected, when no account has that name and none is linked to the login: the account you just added may be that one. The line under the box says so. Keep it only if you signed in to that account: named with the login's email, the account is linked to the login, and **Use** on it then uses the login. Otherwise type over it.
- A name another account already has is refused, as in **Rename**.

<br clear="right">

**What happens behind the scenes.** The extension runs `claude setup-token` out of sight: on Windows under a hidden console (`conhost --headless`), on macOS and Linux under `script`. It reads the sign-in link and, later, the token from that program's screen with a small built-in terminal emulator. The token stays in memory until it is saved to SecretStorage, and it is never written to the log.

If sign-in fails, the error has a **Run in Terminal** button for the manual way: run `claude setup-token` yourself, copy the token it prints, then choose **Paste a token**.

**Other ways to add an account:**

- **Import the Token in Use** (Command Palette) adds the token that is already in `claudeCode.environmentVariables`, for example one you pasted there by hand before installing this extension.
- **Paste a token** is also in the Command Palette: **Claude Accounts: Add Account: Paste a Token**.

### The same account added twice

Each `claude setup-token` run makes a new token, so one Claude account can end up in the list twice, under two names. The token itself cannot tell whose it is (see [The /login account is also in the list](#the-login-account-is-also-in-the-list)), so the extension compares usage instead:

- After you add an account, it checks the usage of every account at once.
- Two accounts whose readings, taken within 3 minutes of each other, have the same reset time and the same percent used (within 1 point) in both the 5-hour and the weekly window share one quota: they are most likely one Claude account. Accounts with no usage yet are not compared: the usage check starts their windows together, so different accounts get the same reset times.
- The extension then asks whether to merge them. **Merge** keeps the account added first, with its name, place and `/login` link, gives it the token of the other one, and removes the other one. A usage limit of either one stays. **Not the Same** keeps both, and the extension does not ask about that pair again.

## When an account runs out of usage

<img src="docs/images/usage-limit.png" width="340" align="right" alt="The account in use is out of usage: 5-hour limit reached, back in 52m, with the 5-hour bar at 100%">

When a session on the account in use hits its limit:

- **With auto-switch on** (the default), the extension marks the account as limited and writes the token of the next ready account below it in the list, wrapping around to the top. Open chats restart on it once none of them is working (see [How it works](#how-it-works)). The status bar shows the new account, and **Log** says why it switched. With `claudeAccounts.afterSwitch` set to `notify`, a notification tells you which account it switched to, with **New Chat** and **Reload Window** buttons, and open chats keep failing until you start a new chat or reload, because they still hold the old token.
- **With auto-switch off**, the account is still marked as limited, and a notification offers **Switch Account** instead of switching.
- **When no account is ready**, the extension tells you so (at most once every 10 minutes) and stays on the current one. The view shows when each account comes back.

The limited account shows which limit it hit (`5-hour limit`, `weekly limit`, `weekly Opus limit`…) and counts down to the reset time Claude Code reported. If Claude Code gave no reset time, the account is blocked for `claudeAccounts.fallbackCooldownMinutes` (60 by default).

When the reset time passes, the account is ready again. If the account in use is still blocked, the extension switches back to the account that came back, so you are not stuck waiting while another account has usage.

**Mark Out of Usage & Switch** (in the view's **⋯** title menu and the Command Palette) does this by hand: it marks the account in use as limited and switches. Use it when Claude says you are out of usage but the extension did not catch it.

<br clear="right">

## Usage checks

To show how much of each account's 5-hour and weekly windows is used, the extension asks Claude Code, in one of two ways:

- **With `/usage`, for free.** This works for an account that has a login Claude Code can run `/usage` on: the account linked to Claude Code's own login (`/login`), and any account you signed in to for usage checks (see [Free usage checks with /usage](#free-usage-checks-with-usage)). The extension runs `claude -p "/usage"` on that login. Claude Code answers it itself, without asking a model, so the check costs no quota. When your plan has a weekly Sonnet or Opus window, it shows too.
- **With a tiny request**, for every other account. The extension runs `claude -p` once with that account's token, for a single tiny request to Haiku. Claude Code reports the usage windows it reads from the rate-limit headers of the answer. This is the same information Claude Code uses for its own quota.

Both are made to be as light and as isolated as possible:

- no tools, and no hooks, plugins, MCP servers or `CLAUDE.md` from your setup (`--safe-mode`, `--strict-mcp-config`, `--tools ""`),
- no saved session, so it never shows up in your history or in the transcripts the extension watches (`--no-session-persistence`),
- the token is passed to the `claude` process in its environment, never on its command line, and variables that would override it or the login (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, the Bedrock, Vertex and Foundry switches) are removed for that process.

When checks run:

- The focused VS Code window checks every account whose last check is more than 10 minutes old, up to four accounts at a time.
- The refresh button above the list checks every account again at once.
- The last reading is kept, so the figures show right after a reload. A window whose reset time has passed shows 0% until the next check.
- When Anthropic answers that the check itself was rate-limited, the extension waits until the time it was given before checking that account again.

A check with a token costs a few tokens of the account's quota and takes a few seconds. On an account that has not been used for a while, it also starts its 5-hour window. A check with `/usage` costs nothing and starts nothing.

### Free usage checks with /usage

A token made by `claude setup-token` cannot run `/usage`. `/usage` reads Anthropic's usage endpoint (`/api/oauth/usage`), which needs the `user:profile` scope, and these tokens only have `user:inference`. A login made with `/login` or `claude auth login` has that scope. So an account can be signed in a second time, only to check its usage:

1. In the account's **⋯** menu, choose **Check usage for free (sign in)…**.
2. Choose to open the browser or to copy the link, as when you add an account. The extension runs `claude auth login` out of sight, with `CLAUDE_CONFIG_DIR` set to a folder of that account's own. The login is saved there, and Claude Code's own `/login` is not touched. When the account is named with an email, that email is filled in on the sign-in page.
3. Sign in to the same Claude account and click **Authorize**.

The extension then asks Claude Code who signed in. If the account is named with another email, it asks before keeping the login, because the usage shown would be the other account's. From then on, the account's usage comes from `/usage`. Its token still does the work in Claude Code. The account linked to `/login` needs none of this: it uses Claude Code's own login.

If the login stops working (signed out, expired or revoked), the extension goes back to checking with the token and offers to sign in again. **Stop free usage checks**, in the same menu, signs the login out (`claude auth logout`) and deletes its folder. Removing the account does the same.

## Remote Control and Claude Code's own login

<img src="docs/images/remote-control.png" width="340" align="right" alt="Claude Code's own login in use: In use through /login, Signed in as Alex, Remote Control works, with the linked account tagged /login in the list">

Remote Control (`/remote-control` in Claude Code) does not work with the accounts in this list. A `claude setup-token` token only has the `user:inference` scope, and Claude Code refuses it with *Remote Control requires a full-scope login token*. A token in `claudeCode.environmentVariables` also takes priority over the account you signed in to with `/login`.

The status bar tooltip says so while an account token is in use. With `claudeAccounts.afterSwitch` set to `notify`, the notification after each switch to an account token says it too and offers **Use Claude Code Login**. If **Enable Remote Control for all sessions** is on in Claude Code, every new chat on an account token shows a Remote Control error: turn that option off, or use the login.

**To use Remote Control,** choose **Use Claude Code Login (for Remote Control)**: the link under the account in use, the item in the status bar quick pick, or the Command Palette. It removes `CLAUDE_CODE_OAUTH_TOKEN` from `claudeCode.environmentVariables`, keeping your other variables, so new sessions use Claude Code's own login. If Claude asks you to sign in, run `/login` in a Claude chat. Like any switch, this restarts open chats on the login once they finish their turn (see `claudeAccounts.afterSwitch`).

While the login is in use:

- the status bar shows `Claude login`,
- the view shows the name and email the login signs in with, read from Claude Code's global config (`~/.claude.json`, or `.claude.json` in `CLAUDE_CONFIG_DIR`) on this machine only,
- if nobody is signed in, the view says so: run `/login` in a Claude chat,
- picking an account switches back to that account's token.

<br clear="right">

### When the login runs out of usage

The login is treated like one more account:

- With auto-switch on, a usage limit hit by the login's sessions switches to the next ready account. Remote Control stops working until you are back on the login.
- The extension remembers the login's limit and its reset time. When that time passes and the account in use is still blocked, it switches back to the login (with `claudeAccounts.switchBackWhenReset` and auto-switch on), so Remote Control works again. Otherwise it only tells you that the login has usage again.
- **Mark Out of Usage & Switch** also works while the login is in use.

### The /login account is also in the list

Claude Code holds one `/login` at a time. If that same Claude account is also in the list (as a `setup-token` token), the two share one usage quota, and the extension should treat them as one. It knows the login's email, but it cannot learn the email of a `setup-token` token: the token cannot read the account's profile, and `claude setup-token` does not show it. So it links them in one of three ways:

- **On its own,** when exactly one account is named with the login's email (case ignored). This is why naming accounts by email is the easy way.
- **After asking you,** when no account is named with the email but exactly one is named with the login's name (its display name or full name). Accounts of one person often share a name, so the extension asks whether they are the same Claude account, once for each login and account.
- **By hand:** open the account's **⋯** menu and choose **This is my /login account** (Command Palette: **Link or Unlink the /login Account…**). Unless the account is named with the login's email, the extension first shows the name and email the login signs in with and asks whether it is the same account.

Linking does not change which account the login signs in to: that is the account you chose with `/login`. To use another account through the login, run `/login` in a Claude chat and sign in to it.

Once linked, the row shows a `/login` tag, and:

- **Using the linked account means using the login.** **Use** on it (and a double-click, Enter, the quick pick, or an automatic switch to it) removes the token from `claudeCode.environmentVariables` instead of writing the account's token, so Remote Control works. While the login is in use, the row says **In use** and has no **Use** button. If nobody is signed in to Claude Code, **Use** writes the token as for any other account.
- If you link the account whose token is in use, new sessions move to the login right away. If its token ends up in use some other way, the top of the view says that Remote Control does not work on it and offers the login.
- **A limit on one counts for both.** When the login runs out, auto-switch skips the linked account and goes to the next one, so you don't land on a token that is already out of usage. A token that Claude Code rejected does not block **Use** on the linked account, since the token is not used.
- While the login is in use, the top of the view and the status bar show the linked account's usage.
- When both come back, the extension switches back to the login, not to the linked account's token.

Only one account can be linked. Choose **Unlink from /login** in its menu to undo it; the extension then stops linking an account to that login on its own.

When you sign in to another Claude account with `/login`, the extension notices (the account id in Claude Code's config changes). It unlinks the old account, forgets the old login's usage limit, and links the account named with the new email, if there is one.

## Keyboard shortcuts

| Keys | Command | What it does |
| --- | --- | --- |
| `Ctrl+Alt+[` | Claude Accounts: Switch to Previous Account | Uses the account above the current one in the list |
| `Ctrl+Alt+]` | Claude Accounts: Switch to Next Account | Uses the account below the current one in the list |

- Both shortcuts wrap around the list. They skip accounts that are limited, disabled or have a rejected token. To use one of those anyway, pick it from the status bar quick pick.
- VS Code has no default binding for these keys. Arrow-key combinations were left alone on purpose: `Ctrl+Alt`, `Shift+Alt`, `Ctrl+Shift` and `Ctrl+Shift+Alt` with Up/Down already add cursors, copy lines, or extend and column-select. `Win+Shift+Up/Down` never reach VS Code on Windows, which uses them to resize the window.
- When the terminal has focus, the terminal gets the keys. To switch from there, add `claudeAccounts.switchNext` and `claudeAccounts.switchPrevious` to `terminal.integrated.commandsToSkipShell`.
- On keyboard layouts where `Ctrl+Alt` acts as AltGr and `AltGr+[` types a character, rebind the keys.
- A switch from the keyboard behaves like any other: `claudeAccounts.afterSwitch` decides between restarting the extensions (the default), reloading the window, a notification or nothing.
- To change the keys, open **Keyboard Shortcuts** (`Ctrl+K Ctrl+S`) and search for `claudeAccounts.switch`.

## Commands

All commands are in the Command Palette under **Claude Accounts**.

| Command | What it does |
| --- | --- |
| Add Account… | Opens the ways to add an account |
| Add Account: Sign In with Browser | Signs in through `claude setup-token` and adds the account |
| Add Account: Paste a Token | Adds an account from a token you made with `claude setup-token` |
| Add Account: Import the Token in Use | Adds the token already in `claudeCode.environmentVariables` |
| Pick Account in Use… | Quick pick of all accounts, with their status |
| Use Account… | Switches to the account you choose |
| Use Claude Code Login (for Remote Control) | Removes the token from the setting, so new sessions use `/login` |
| Link or Unlink the /login Account… | Marks an account as the same Claude account as `/login`, or undoes it |
| Switch to Next Account / Switch to Previous Account | Moves down or up the list to the next ready account |
| Mark Out of Usage & Switch | Marks the account in use as limited and switches |
| Turn On Auto-Switch / Turn Off Auto-Switch | Same as the toggle in the view |
| Enable Account… / Disable Account… | Includes or excludes an account from automatic switches |
| Rename Account… | Renames an account |
| Update Account Token… | Signs in again for an account, or pastes a new token |
| Clear Usage Limit or Token Error… | Removes a limit or an error you know is no longer true |
| Move Account Up… / Move Account Down… | Changes the priority order |
| Remove Account… | Removes an account and deletes its saved token |
| Run setup-token in Terminal | Opens `claude setup-token` in a terminal, for the manual way |
| Check Usage for Free: Sign In to an Account… | Signs an account in with `claude auth login`, so its usage is checked with `/usage` |
| Stop Free Usage Checks of an Account… | Signs that login out; the account's usage is checked with its token again |
| Refresh Usage | Checks every account's usage again |
| Show Log | Opens the extension's log |

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `claudeAccounts.autoSwitch` | `true` | Switch accounts when the one in use hits a usage limit. The Auto-switch toggle in the view changes this setting. |
| `claudeAccounts.switchOnAuthError` | `true` | Switch accounts when Claude Code rejects the token in use (expired or revoked). |
| `claudeAccounts.switchBackWhenReset` | `true` | When the account in use is still blocked and another account gets its usage back, switch to that account. Claude Code's own login counts as one. Needs auto-switch on. |
| `claudeAccounts.afterSwitch` | `restartExtensions` | What to do after a switch. `restartExtensions`: in every VS Code window, restart the extensions once no Claude session there is in the middle of a turn, without a notification; Claude Code reopens its sessions with the new token, and the window, editors and terminals stay. `reloadWindow`: the same, but reload the whole window. `notify`: a notification with New Chat and Reload Window. `none`: nothing. |
| `claudeAccounts.fallbackCooldownMinutes` | `60` | Minutes to treat an account as out of usage when the reset time is unknown, for example when you mark it yourself. |
| `claudeAccounts.projectsDir` | (empty) | Folder of Claude Code transcripts. Empty means `<CLAUDE_CONFIG_DIR or ~/.claude>/projects`. |

## Privacy and security

- **Tokens** are kept in VS Code SecretStorage, which your operating system encrypts. The one exception is the token in use: it has to be in `claudeCode.environmentVariables` for the Claude Code extension to read it, and that setting is plain text in your user `settings.json`. If you use Settings Sync, check whether it syncs that setting.
- **Tokens never appear in the log,** in notifications or on a command line. Output from Claude Code is cleaned of anything that looks like a token before it is shown or logged.
- **The extension itself sends nothing anywhere.** It has no telemetry and no server, and makes no network requests of its own. The only network traffic it causes goes through Claude Code, to Anthropic: the sign-ins (`claude setup-token`, `claude auth login`) and the usage checks (`claude -p`).
- **Usage logins** (see [Free usage checks with /usage](#free-usage-checks-with-usage)) are saved by Claude Code itself, in a folder of each account in VS Code's storage for this extension (`usage-logins/<account id>`). Like `~/.claude`, that is a `.credentials.json` file in the folder on Windows and Linux, and the Keychain on macOS.
- **Transcripts are read, not changed.** The extension reads new lines of Claude Code's transcript files to find usage-limit and token errors, and reads `~/.claude.json` for the email and name of the `/login` account. It does not modify either.
- **Removing an account** deletes its saved token from SecretStorage. If it is the account in use, its token stays in `claudeCode.environmentVariables` until you switch to another account or to the login; the confirmation says so.

## Troubleshooting

**The extension switched, but Claude still says I'm out of usage.** That chat started before the switch and still holds the old token. Start a new chat, or reload the window. This happens when `claudeAccounts.afterSwitch` is `notify` or `none`; set it back to `restartExtensions` to restart every window's chats after each switch. It also happens while another chat of that window is still working: the restart waits for it (**Log** says which session). A window whose workspace settings set `claudeCode.environmentVariables` is not restarted: the switch does not change its token.

**An account shows "Token rejected".** Claude Code refused its token: it expired (tokens last one year), was revoked, or belongs to an account that lost access. Open the account's **⋯** menu and choose **Update token…** to sign in again. If you know the error is stale, **Clear limit or error** removes it.

**Browser sign-in signs in to the wrong account.** Your browser was already signed in to another Claude account. Choose **Copy sign-in link** instead and open the link in a private window or another browser profile.

**Browser sign-in fails or times out.** Check that `claude` runs in a terminal. Then use the manual way: **Run setup-token in Terminal**, copy the token, and **Paste a token**. The terminal opens in the editor area on purpose: in a short terminal panel `claude` may never draw the line with the token.

**The usage figures say "Checking usage…" or show an error.** The check needs the `claude` command on your PATH. Click the refresh button to try again, and open **Log** to see what Claude Code answered.

**Remote Control says it needs a full-scope login token.** An account token is in use. Choose **Use Claude Code Login (for Remote Control)** and start a new chat.

**A limit was blamed on the wrong account.** This can happen with an old chat reopened after a switch, without reloading the window (see [Known limits](#known-limits)). Use **Clear limit or error** on the account that is not really limited.

## Known limits

- It only affects Claude Code sessions run by the VS Code extension, which reads `claudeCode.environmentVariables`. Claude Code running in a separate terminal is not affected.
- Remote Control works only on Claude Code's own login, not with an account from the list (see [Remote Control](#remote-control-and-claude-codes-own-login)).
- Each session is tied to the account in use when the extension first sees its transcript. If you reopen an old chat (one active in the last 6 hours) after switching, without reloading the window, a limit error from that chat may be blamed on the old account. Reloading the window after a switch is the safest choice.
- With several VS Code windows open, only the window that has the session's folder open reacts to that session's errors. After its switch, every window restarts its own chats, each when its own Claude sessions are done.
- Whether a session is working is read from its transcript. A session waiting for your permission counts as working, for up to 15 minutes without a write. A restart also restarts the other extensions of the window.
- Browser sign-in needs the `claude` command on your PATH, and the browser must run on the same machine, because the sign-in page reports back to `localhost`. With VS Code Remote (SSH, WSL, containers), use the manual way. The macOS and Linux path (`script`) follows its documentation but has not been tried yet.
- When you run `claude setup-token` yourself, use a tall terminal. If its screen is taller than the terminal, `claude` draws only the bottom rows, and in a short terminal panel the token line is never printed. **Run in Terminal** opens the terminal in the editor area for this reason. Browser sign-in is not affected: it uses a hidden 200×60 console.
- The token is read from the `claude setup-token` screen. If a later Claude Code release changes the text on that screen, sign-in reports an error and you can use the manual way.

## Development

```bash
npm install
npm test          # compile and run the unit tests
npm run package   # build claude-auto-switcher.vsix
code --install-extension claude-auto-switcher.vsix
```

[docs/logic-flow.html](docs/logic-flow.html) explains how the code works: the modules, the path from a transcript line to a switch, sign-in, usage checks, the login, and the webview.

Releases are published to the Marketplace by the GitHub Actions workflow in `.github/workflows/publish.yml` when a `v*` tag is pushed. The tag must match the version in `package.json`.

## License

[MIT](LICENSE)
