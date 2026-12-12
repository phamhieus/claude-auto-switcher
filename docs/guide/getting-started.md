# Getting started

Set up the extension in a few minutes: install it, add your accounts, pick the first one.

## What you need

- VS Code 1.94 or later, with the **Claude Code** extension.
- The `claude` command. If it is not on your PATH, the extension uses the copy that comes with Claude Code.

## 1. Install

- **From the Marketplace:** search for **Claude Auto Switcher** in the Extensions view and click **Install**. VS Code keeps it up to date.
- **From a `.vsix` file:** in the Extensions view, choose **⋯ → Install from VSIX…** and pick the file. Install a newer file over the old one to update, then reload the window.

Updating keeps your accounts, tokens and saved logins.

## 2. Add your accounts

1. Click **Claude Accounts** in the activity bar (the left edge of VS Code).
2. Click **Sign in with browser**.
3. Sign in to the account in your browser and click **Authorize**.
4. The account is added and named with its email. To change the name, choose **Rename…** in its **⋯** menu.

Repeat for each account. There are three ways to add one, under **Add account**:

| Way | Use it when |
| --- | --- |
| **Sign in with browser** | Your browser is signed in to the account you want to add, or to none. |
| **Copy sign-in link** | Your browser is signed in to another Claude account. Open the link in a private window. |
| **Paste a token** | You made a token with `claude setup-token`. Use this with Remote SSH, WSL or containers, where browser sign-in does not work. |

On macOS, or where Claude Code keeps logins in Windows Credential Manager, a second sign-in follows. It gets a one-year token, which the extension needs to switch to that account.

## 3. Set the order

Drag the accounts up and down. Auto-switch tries them from top to bottom.

## 4. Pick the account to start with

Point at the account and click **Use**, or double-click it. The top of the view and the status bar now show that account.

## What happens next

- New Claude chats, and `claude` run in VS Code's terminals, use the account in use.
- When it runs out of usage, the next ready account takes over. Open chats reload on the new account once Claude finishes its answer. See [Auto-switch](auto-switch.md).

## Next steps

- [The Accounts view](accounts-view.md): what each part shows.
- [Remote Control](remote-control.md): keep it working after a switch.
- [Telegram](telegram.md): use Claude from your phone.
