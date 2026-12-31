# Usage

See how much of each account's usage is left, and when it resets.

## Where you see it

- **The account in use** (top of the view): the **5-hour** and **Weekly** figures, each with a bar and the day and time it resets, such as **Resets today 14:00** or **Resets Sat, Jan 2, 10:29** (point at it for how long until then and the full date). While auto-switch is on, a mark across each bar shows its auto-switch threshold, if it is under 100%. A plan with only a weekly limit, such as Ultra, shows one large figure and an **Ultra** chip.
- **The accounts list:** small figures on each row, such as **5h 38% · 7d 24%**. Some plans add a weekly figure for Opus or Sonnet.
- **The status bar:** the figure closest to its limit, and the time until it resets, such as **Claude 38% 2h 10m**.

## Reading the colours

While auto-switch is on, the 5-hour and weekly figures are coloured by their [auto-switch threshold](auto-switch.md#auto-switch-thresholds), if it is under 100%:

| Colour | Usage |
| --- | --- |
| Normal | More than 10 points under the threshold |
| Amber | Within 10 points of the threshold |
| Red | At the threshold or over it |

Otherwise (auto-switch off, a threshold at 100% as by default, and the Opus and Sonnet weekly figures):

| Colour | Usage |
| --- | --- |
| Normal | Under 70% |
| Amber | 70% to 89% |
| Red | 90% and over |

An account out of usage shows the limit it hit and when it comes back, such as **5-hour limit · back in 1h 25m**; point at the countdown for the exact day and time. One past a threshold shows **Over 95% · resets 14:00**: auto-switch passes it over until then.

## How it is checked

| Account | How | Cost |
| --- | --- | --- |
| Your `/login` account, and any account with a saved login | Claude Code's `/usage` | Free |
| Other accounts (token only) | One tiny request to Claude | A few tokens |

Usage is read again about every 10 minutes.

**Tip:** to check an account for free, save a login for it: **Save a login for Remote Control…** in its **⋯** menu. It also makes Remote Control work on that account. See [Remote Control](remote-control.md).

## Refreshing by hand

- **Every account:** click the circular arrow in the view's title bar.
- **One account:** choose **Refresh usage** in its **⋯** menu.
- From the Command Palette: **Claude Accounts: Refresh Usage**.

## If something goes wrong

- **No usage data yet:** the account has not been checked. Click refresh. If it stays, open **Log** to see why.
- **The figures look old:** they are read every 10 minutes. Refresh to read them now.
