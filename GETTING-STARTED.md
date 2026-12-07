# Getting started: omp with Claude and ChatGPT accounts

This guide installs [omp (Oh My Pi)](https://github.com/can1357/oh-my-pi) and this plugin, then signs in to a Claude subscription and a ChatGPT subscription. It works on a desktop and on a machine you reach over SSH.

You need:

* macOS or Linux
* A Claude Pro/Max subscription, a ChatGPT Plus/Pro subscription, or both
* omp 18.22 or newer (tested with 19.4.8)

## 1. Install omp

```sh
curl -fsSL https://omp.sh/install | sh
omp --version
```

If `omp` is not found, open a new shell so the updated `PATH` applies. Other ways to install: `brew install can1357/tap/omp` or `bun install -g @oh-my-pi/pi-coding-agent`.

## 2. Install the plugin

From GitHub:

```sh
omp install git:github.com/jpswensen/omp-multi-auth
```

Or from a clone, if you want to change the plugin. omp links the directory, so `git pull` and a restart of omp update it:

```sh
git clone https://github.com/jpswensen/omp-multi-auth
omp install ./omp-multi-auth
```

Do not install the original `tuandinh0801/omp-multi-auth` at the same time: both register `/multi-auth`. `omp plugin list` shows what is installed; `omp plugin uninstall <name>` removes a plugin.

Start omp and type `/multi-auth`. The **Multi-account manager** menu should open.

## 3. Sign in to Claude

In omp:

```
/multi-auth add anthropic
```

**On a desktop**, the browser opens. Sign in, approve, and omp finishes on its own.

**Over SSH**:

1. omp shows a sign-in URL. On terminals that allow it, the plugin also copies the URL to your local clipboard (in tmux, set `set -g set-clipboard on`).
2. Open the URL in the browser on your own computer, sign in, and approve.
3. The browser then goes to `http://localhost:54545/callback?code=…` and shows an error page. That is expected: the page belongs to the remote machine.
4. Copy the **whole URL** from the address bar and paste it into omp's prompt. If the page shows a code instead, paste the code.

omp then asks for a label, such as `work` or `personal`. The label is optional; it names the account in lists and on the status line.

To add a second Claude account, run the command again and sign in as the other account. Use a private browser window, or sign out of claude.ai first, or the browser reuses the account you are already signed in to.

## 4. Sign in to ChatGPT (Codex)

```
/multi-auth add openai-codex
```

Choose how to sign in:

* **Browser link + paste redirect URL**: the same steps as Claude. Over SSH the error page is `http://localhost:1455/auth/callback?code=…`; paste that whole URL.
* **Device code**: omp shows a short code. Open `auth.openai.com/codex/device` on any device, sign in, and enter the code. Nothing to paste.

To use an OpenAI **API key** instead of a ChatGPT subscription, run `/multi-auth add openai` and paste the `sk-…` key. Keys for DeepSeek, OpenRouter, Groq and others are under `/multi-auth add` → **API key…**.

## 5. Check that it works

```
/multi-auth list
```

shows every account by provider; `●` marks the one serving this session. Then:

```
/multi-auth limits
```

shows each account's quota windows, for example `5h: 58% left, resets in 2h 13m` and `7d: 80% left, resets in 3d 4h`.

Pick a model with `/model`: a Claude model uses your Claude accounts and a GPT model uses your ChatGPT accounts. Send a message. The status line then shows the account and its tightest quota window, such as `acct: work · 5h 42% ~2h`. The account name appears once the provider has two or more accounts.

## 6. Choosing between accounts

By default omp picks the account with the most quota left and moves to another account when one is rate-limited. To control it:

| Command | Effect |
|---|---|
| `/multi-auth switch work` | Use the account labelled `work` in this session |
| `/multi-auth default work` | Start every new session on `work`; run again to clear |
| `/multi-auth rename` | Change a label |
| `/multi-auth remove` | Sign out and delete an account |

## Troubleshooting

| Problem | Fix |
|---|---|
| `/multi-auth` is an unknown command | Restart omp. Check `omp plugin list` shows `omp-multi-auth`. |
| `Login failed: … invalid_grant` or `token_expired` | Sign-in codes are single-use and expire within minutes. Run the `add` command again and paste the new URL right away. |
| The paste prompt comes back after you paste | omp ignores a URL without a `code=` or from another sign-in attempt. Paste the full address from the attempt omp just started. |
| The wrong account was added | `/multi-auth remove` it, then add again from a private browser window. |
| `limits` says "no usage data yet" | Run `/multi-auth limits --refresh`. If it persists, the provider's usage service is not answering; try again later. |
| "usage check rejected the sign-in" | The account's sign-in expired or was revoked. Run `/multi-auth add` for that provider again. |

Credentials live in omp's own store (`~/.omp/agent/agent.db`). The plugin keeps only labels and defaults in `~/.omp/agent/multi-auth.json`.
