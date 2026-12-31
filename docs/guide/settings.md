# Settings, commands and shortcuts

## Shortcuts

| Keys | Does |
| --- | --- |
| `Ctrl+Alt+]` | Switch to the next account |
| `Ctrl+Alt+[` | Switch to the previous account |

To change them: **File → Preferences → Keyboard Shortcuts**, then search for **Claude Accounts**.

## Commands

Press `Ctrl+Shift+P` (Command Palette) and type **Claude Accounts** to see them all. Most are also buttons or menu items in the view.

### Switch accounts

| Command | Does |
| --- | --- |
| **Pick Account in Use…** | Lists your accounts and **Claude Code login** with their usage; pick one. Same as clicking the status bar. |
| **Use Account…** | Switches to the account you pick. |
| **Switch to Next Account** | Moves to the next account in the list (`Ctrl+Alt+]`). |
| **Switch to Previous Account** | Moves to the previous account (`Ctrl+Alt+[`). |
| **Mark Out of Usage & Switch** | Marks the account in use out of usage for an hour, then moves on. |
| **Use Claude Code Login (for Remote Control)** | New chats use Claude Code's own `/login`. |
| **Turn On Auto-Switch** / **Turn Off Auto-Switch** | Same as the **Auto-switch** switch in the view. |

### Add and manage accounts

| Command | Does |
| --- | --- |
| **Add Account…** | Asks how: browser, sign-in link or token. |
| **Add Account: Sign In with Browser** | Adds an account by signing in. |
| **Add Account: Paste a Token** | Adds an account from a `claude setup-token` token. |
| **Add Account: Import the Token in Use** | Adds the token Claude Code already uses (from `claudeCode.environmentVariables`). |
| **Run setup-token in Terminal** | Runs `claude setup-token`, so you can copy a token. |
| **Rename Account…** | Changes an account's name. |
| **Update Account Token…** | Replaces an account's token. |
| **Link or Unlink the /login Account…** | Marks which account is Claude Code's `/login`, so they share one usage limit. |
| **Enable Account…** / **Disable Account…** | A disabled account is never switched to. |
| **Clear Usage Limit or Token Error…** | Forgets an out-of-usage mark or a token error. |
| **Move Account Up…** / **Move Account Down…** | Changes the order auto-switch uses. |
| **Remove Account…** | Deletes an account from the extension. |

### Remote Control

| Command | Does |
| --- | --- |
| **Save a Login for Remote Control…** | Signs in once for an account, so Remote Control works when you switch to it. |
| **Use a Saved Login for Remote Control…** | Lets an older saved login move into `/login`. |
| **Remove the Saved Login of an Account…** | Forgets an account's saved login. |

### Telegram

| Command | Does |
| --- | --- |
| **Telegram…** | Everything about the bot in one menu. |
| **Telegram: Add a Bot…** | Sets up a new bot. |
| **Telegram: Start or Show the Claude Session** | Starts the session, or shows its terminal. |
| **Telegram: Stop the Claude Session** | Stops it; the bot stops answering. |
| **Telegram: Allow Someone Else…** | Lets one more person use the bot. |
| **Telegram: Remove the Bot in Use…** | Forgets the bot in use. |

### Usage and log

| Command | Does |
| --- | --- |
| **Refresh Usage** | Checks every account's usage now. |
| **Show Log** | Shows what the extension did and why. |

## Settings

Open them with **Settings** at the bottom of the view, or search for `claudeAccounts` in VS Code's settings.

### Switching

| Setting | Default | What it does |
| --- | --- | --- |
| `claudeAccounts.autoSwitch` | `true` | Switch when the account in use hits a usage limit. |
| `claudeAccounts.switchAt5HourPercent` | `100` | Also switch when the account reaches this percent of its 5-hour usage. `100`, the default, waits for the limit. |
| `claudeAccounts.switchAtWeeklyPercent` | `100` | Also switch when the account reaches this percent of its weekly usage. `100`, the default, waits for the limit. |
| `claudeAccounts.switchOnAuthError` | `true` | Switch when Claude Code rejects the token in use. |
| `claudeAccounts.switchBackWhenReset` | `true` | Switch to an account that gets its usage back while the one in use is still blocked. |
| `claudeAccounts.fallbackCooldownMinutes` | `60` | How long an account stays blocked when its reset time is unknown. |

### After a switch

| Setting | Default | What it does |
| --- | --- | --- |
| `claudeAccounts.afterSwitch` | `restartExtensions` | How open chats move to the new account. See [Auto-switch](auto-switch.md#what-happens-to-your-chats). |
| `claudeAccounts.useInTerminals` | `true` | `claude` run in VS Code's terminals uses the account in use. |

### Logins

| Setting | Default | What it does |
| --- | --- | --- |
| `claudeAccounts.switchLogins` | `true` | Switching to an account with a saved login moves it into Claude Code's `/login`, so Remote Control works. See [Remote Control](remote-control.md). |

### Other

| Setting | Default | What it does |
| --- | --- | --- |
| `claudeAccounts.projectsDir` | (empty) | Folder of Claude Code transcripts. Empty means `~/.claude/projects`. |
