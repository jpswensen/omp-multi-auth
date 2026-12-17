# omp-multi-auth (v2)

Multiple Claude / ChatGPT accounts and API keys in [omp (Oh My Pi)](https://github.com/can1357/oh-my-pi) ≥ 18.22. The login also works on headless machines you reach over SSH.

This is a rewrite of [`tuandinh0801/omp-multi-auth`](https://github.com/tuandinh0801/omp-multi-auth). The original cloned each account into a fake provider (`anthropic-2`, …), and its "login" only typed `/login anthropic-2` into a hidden editor. OMP's `/login` never shows a paste-back box for those cloned ids, so logins could not finish when the browser was on another machine.

Version 2 uses OMP's **native credential pool** instead. OMP 18.22 can already store several OAuth accounts per provider, rotate between them on rate limits, and pin one account to a session. This plugin adds the missing UI on top of that.

## Install

```bash
omp install git:github.com/jpswensen/omp-multi-auth   # from GitHub
omp install /path/to/omp-multi-auth                  # or link a local clone
```

Restart omp afterwards. [GETTING-STARTED.md](GETTING-STARTED.md) walks through installing omp and signing in to Claude and ChatGPT.

## Commands

| Command | What it does |
|---|---|
| `/multi-auth` | Menu |
| `/multi-auth add [anthropic\|openai-codex\|<provider>]` | Sign in to another account (also re-logs in an expired one), or store another API key |
| `/multi-auth switch [query]` | Use a specific OAuth account in **this session** (OMP session pin) |
| `/multi-auth list` | Show accounts and API keys. `●` marks the one serving this session |
| `/multi-auth limits [--refresh]` | Quota windows of every account: percent left, reset time, ready / watch / low / blocked |
| `/multi-auth default [query]` | OAuth account new sessions start on. Run it again on the same account to clear it |
| `/multi-auth rename [query]` | Set a friendly label such as "work" or "personal" |
| `/multi-auth remove [query]` | Log out and delete one account, or delete one API key |

`query` matches a label, an email, an org/plan name or a masked key, for example `/multi-auth switch work`.

The status line shows the tightest quota window of the account serving the current model, such as `5h 42% ~2h` (percent left, time to reset). When the provider has two or more accounts it also names the account: `acct: work · 5h 42% ~2h`. It refreshes every minute and after each reply.

## Logging in over SSH (headless)

1. Run `/multi-auth add`, then pick Claude or ChatGPT.
2. Open the sign-in URL shown by omp in your local browser. The plugin also
   attempts to copy it via OSC 52 on terminals that support clipboard forwarding
   (in tmux, enable `set -g set-clipboard on`).
3. Approve in the browser. It then redirects to `http://localhost:…/callback?code=…`. That page fails to load because the server is on the remote machine, which is expected.
4. Copy that **full URL** from the address bar and paste it into the dialog. If the page shows a code instead, paste the code.

On a local desktop the browser opens automatically and the localhost callback completes on its own. The paste box is just ignored.

**ChatGPT alternative:** choose **Device code**. You get a short code to enter at `auth.openai.com/codex/device` on any device, with no URL pasting.

## API keys

`/multi-auth add` → **API key…** offers OpenAI, DeepSeek, Mistral, Groq, xAI, Google Gemini, OpenRouter, Together AI, Fireworks AI, Cerebras, Moonshot, Z.AI, MiniMax (Global and China) and OpenCode Go. `/multi-auth add <provider>` takes those ids directly. Paste the key into the masked prompt and optionally label it.

Keys go into OMP's own credential pool next to the OAuth accounts. They are tried before the provider's environment variable (`OPENAI_API_KEY`, …). OMP gives each session one key and moves to another when a key is rejected (401/403) or out of quota. Unlike OAuth accounts, keys cannot be pinned to a session, so `switch` and `default` list OAuth accounts only.

OMP uses a `--api-key` flag, a `models.yml` key or an OAuth login for the same provider before stored keys; `add` warns when one of those is set.

## Limits

`/multi-auth limits` reads the same usage reports as OMP's `/usage`, for every stored account of every provider: Claude 5-hour and weekly windows (per model tier too), Codex primary and weekly windows, OpenCode Go 5-hour, weekly and monthly windows, and any other provider OMP has a usage endpoint for. OMP caches these reports for a few minutes (setting `usage.refreshInterval`); `--refresh` re-checks now.

An account is **blocked** when the provider says the window is exhausted, **low** at 15% left or less, **watch** at 30% or less, otherwise **ready**. A Codex window that is used up but still covered by credits counts as low. Model-specific windows are listed but do not decide the verdict.

## How it routes

* All accounts stay under the real `anthropic` / `openai-codex` providers. Claude Code / Codex request handling, usage tracking and model lists all behave exactly as they do with stock OMP.
* With no pin, OMP chooses an account by remaining quota and fails over automatically on rate limits.
* `switch` pins an account to the session. OMP keeps that account unless it becomes unavailable (for example, hard-rate-limited).
* `default` re-applies a pin when each new session starts.
* Subagents, vibe workers included, use the accounts their parent session is using, and follow a later `switch` at their next turn. OMP (19.7.0) does this for `task` subagents only; without the plugin each vibe worker picks its own account. Failover on rate limits still applies, so a worker can move to another stored account when the chosen one is exhausted.

## Files

| Path | Contents |
|---|---|
| `~/.omp/agent/agent.db` | Credentials (OMP's own store; managed by OMP) |
| `~/.omp/agent/multi-auth.json` | This plugin's labels and per-provider defaults only |

`PI_CODING_AGENT_DIR` overrides `~/.omp/agent`.

## Tests

```bash
npm test                                  # unit tests (node ≥ 22.18)
node tests/run-all.mjs --host             # plus the host tests below
BUN_BE_BUN=1 omp tests/run-all.mjs --host # same, without node: the omp binary doubles as bun
```

The host tests run omp in a throwaway agent dir:

* `rpc_paste_login_check.py [provider …]` (default `anthropic openai-codex`) simulates SSH and checks that the sign-in URL is shown, a paste prompt appears, and a pasted redirect URL reaches the provider's token endpoint, which rejects the fake code as expected. Needs network.
* `vibe_account_check.py` runs the TUI in `tmux` against a local mock of the Codex API with two fake accounts, spawns a vibe worker and checks which account serves it. No network or real account.
* `rpc_api_key_check.py` adds two OpenAI keys, checks that `list` shows them masked and labelled and that no key reaches `multi-auth.json`, removes one, and runs `limits`.

Requirements: `omp` and `python3` on PATH; `vibe_account_check.py` also needs `tmux` (skipped without it).

## Dropped from v1

* Cloned `<provider>-N` providers
* Model presets
* Project `allowedSubs`
* Cursor dashboard API keys (`crsr_…`); Cursor browser sign-in is under **Other OAuth provider…**
