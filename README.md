# omp-multi-auth (v2)

Multiple Claude / ChatGPT accounts in [omp (Oh My Pi)](https://github.com/can1357/oh-my-pi) ≥ 18.22. The login also works on headless machines you reach over SSH.

This is a rewrite of [`tuandinh0801/omp-multi-auth`](https://github.com/tuandinh0801/omp-multi-auth). The original cloned each account into a fake provider (`anthropic-2`, …), and its "login" only typed `/login anthropic-2` into a hidden editor. OMP's `/login` never shows a paste-back box for those cloned ids, so logins could not finish when the browser was on another machine.

Version 2 uses OMP's **native credential pool** instead. OMP 18.22 can already store several OAuth accounts per provider, rotate between them on rate limits, and pin one account to a session. This plugin adds the missing UI on top of that.

## Install

```bash
omp install /path/to/omp-multi-auth      # links the directory
```

Restart omp afterwards.

## Commands

| Command | What it does |
|---|---|
| `/multi-auth` | Menu |
| `/multi-auth add [anthropic\|openai-codex\|<provider>]` | Sign in to another account (also re-logs in an expired one) |
| `/multi-auth switch [query]` | Use a specific account in **this session** (OMP session pin) |
| `/multi-auth list` | Show accounts. `●` marks the one serving this session |
| `/multi-auth default [query]` | Account new sessions start on. Run it again on the same account to clear it |
| `/multi-auth rename [query]` | Set a friendly label such as "work" or "personal" |
| `/multi-auth remove [query]` | Log out and delete one account |

`query` matches a label, an email, or an org/plan name, for example `/multi-auth switch work`.

When the current model's provider has two or more accounts, the status line shows `acct: <label or email>`.

## Logging in over SSH (headless)

1. Run `/multi-auth add`, then pick Claude or ChatGPT.
2. Open the sign-in URL shown by omp in your local browser. The plugin also
   attempts to copy it via OSC 52 on terminals that support clipboard forwarding
   (in tmux, enable `set -g set-clipboard on`).
3. Approve in the browser. It then redirects to `http://localhost:…/callback?code=…`. That page fails to load because the server is on the remote machine, which is expected.
4. Copy that **full URL** from the address bar and paste it into the dialog. If the page shows a code instead, paste the code.

On a local desktop the browser opens automatically and the localhost callback completes on its own. The paste box is just ignored.

**ChatGPT alternative:** choose **Device code**. You get a short code to enter at `auth.openai.com/codex/device` on any device, with no URL pasting.

## How it routes

* All accounts stay under the real `anthropic` / `openai-codex` providers. Claude Code / Codex request handling, usage tracking and model lists all behave exactly as they do with stock OMP.
* With no pin, OMP chooses an account by remaining quota and fails over automatically on rate limits.
* `switch` pins an account to the session. OMP keeps that account unless it becomes unavailable (for example, hard-rate-limited).
* `default` re-applies a pin when each new session starts.

## Files

| Path | Contents |
|---|---|
| `~/.omp/agent/agent.db` | Credentials (OMP's own store; managed by OMP) |
| `~/.omp/agent/multi-auth.json` | This plugin's labels and per-provider defaults only |

`PI_CODING_AGENT_DIR` overrides `~/.omp/agent`.

## Tests

```bash
python3 tests/rpc_paste_login_check.py anthropic
python3 tests/rpc_paste_login_check.py openai-codex
```

These drive `/multi-auth add` over `omp --mode rpc` in a throwaway agent dir, with SSH simulated. Each test checks three things:

* the sign-in URL is shown,
* a paste prompt appears,
* a pasted redirect URL reaches the provider's token endpoint, which rejects the fake code as expected.

Requirements: `omp` on PATH and network access.

## Dropped from v1

* Cloned `<provider>-N` providers
* Model presets
* Custom quota checks (use OMP's native `/usage`)
* Project `allowedSubs`
