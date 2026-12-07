#!/usr/bin/env python3
"""Host test: drive `/multi-auth add <provider>` over OMP RPC mode in an isolated
agent dir and verify the headless paste-back path end to end:
  1. the sign-in URL is surfaced,
  2. a paste prompt is offered (no localhost callback needed),
  3. the pasted redirect URL is consumed by the OAuth flow (a fake code reaches
     the provider's token endpoint and is rejected there).
Needs `omp` on PATH and network.
Usage: python3 tests/rpc_paste_login_check.py [provider ...]   (default: anthropic openai-codex)
"""
import re, sys
from urllib.parse import urlparse, parse_qs
from omp_rpc import OmpRpc, ui_text


def check(provider):
    rpc = OmpRpc(env={"SSH_CONNECTION": "1 2 3 4"})
    url = None; paste_prompt = False; result = None
    try:
        for msg in rpc.messages(150):
            if msg.get("type") == "ready":
                rpc.send({"id": "p1", "type": "prompt", "message": f"/multi-auth add {provider}"}); continue
            if msg.get("type") != "extension_ui_request": continue
            method = msg.get("method"); text = ui_text(msg)
            if method == "select":
                opts = msg.get("options") or []
                labels = [o if isinstance(o, str) else o.get("label") for o in opts]
                choice = next((l for l in labels if re.search("paste", l, re.I)), labels[0] if labels else "")
                rpc.respond(msg, value=choice)
            elif method == "notify":
                m = re.search(r"https://\S+", text)
                if m and not url: url = m.group(0)
                if re.search(r"Login failed|Added|Refreshed|cancelled", text, re.I):
                    result = text.strip(); break
            elif method == "input":
                if re.search("paste", text, re.I):
                    paste_prompt = True
                    state = parse_qs(urlparse(url).query).get("state", [""])[0] if url else ""
                    rpc.respond(msg, value=f"http://localhost:1/callback?code=FAKE_CODE_FROM_TEST&state={state}")
                else:
                    rpc.respond(msg, cancelled=True)
            elif method == "confirm":
                rpc.respond(msg, confirmed=False)
    finally:
        err = rpc.close()

    for entry in rpc.log: print("  ui:", entry)
    print("url:", (url or "")[:100] + "…"); print("paste prompt:", paste_prompt); print("result:", result)
    ok = bool(url) and paste_prompt and result is not None and re.search("Login failed", result) \
        and not re.search("cancel|Unknown OAuth provider", result, re.I)
    if not ok:
        print(err); print(f"✗ {provider}: FAILED")
        return False
    print(f"✓ {provider}: headless paste-back login path works")
    return True


results = [check(p) for p in sys.argv[1:] or ["anthropic", "openai-codex"]]
sys.exit(0 if all(results) else 1)
