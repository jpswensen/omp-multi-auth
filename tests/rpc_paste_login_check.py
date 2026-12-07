#!/usr/bin/env python3
"""Host test: drive `/multi-auth add <provider>` over OMP RPC mode in an isolated
agent dir and verify the headless paste-back path end to end:
  1. the sign-in URL is surfaced,
  2. a paste prompt is offered (no localhost callback needed),
  3. the pasted redirect URL is consumed by the OAuth flow (a fake code reaches
     the provider's token endpoint and is rejected there).
Needs `omp` on PATH and network. Usage: python3 tests/rpc_paste_login_check.py [provider]
"""
import json, os, re, select, shutil, subprocess, sys, tempfile, time
from urllib.parse import urlparse, parse_qs

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
provider = sys.argv[1] if len(sys.argv) > 1 else "anthropic"
agent_dir = tempfile.mkdtemp(prefix="omp-multi-auth-rpc-")
env = {**os.environ, "PI_CODING_AGENT_DIR": agent_dir, "SSH_CONNECTION": "1 2 3 4",
       "OPENROUTER_API_KEY": os.environ.get("OPENROUTER_API_KEY", "dummy-key-so-rpc-starts")}
proc = subprocess.Popen(
    ["omp", "--mode", "rpc", "--no-extensions", "--no-skills", "--no-rules", "--no-lsp", "--no-session",
     "--extension", os.path.join(root, "extensions", "multi-auth.ts")],
    cwd=agent_dir, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)

def send(obj):
    proc.stdin.write(json.dumps(obj) + "\n"); proc.stdin.flush()

url = None; paste_prompt = False; result = None; log = []
deadline = time.time() + 150
try:
    while time.time() < deadline and result is None:
        r, _, _ = select.select([proc.stdout], [], [], 1)
        if not r:
            if proc.poll() is not None: break
            continue
        line = proc.stdout.readline()
        if not line: break
        try: msg = json.loads(line)
        except ValueError: continue
        if msg.get("type") == "ready":
            send({"id": "p1", "type": "prompt", "message": f"/multi-auth add {provider}"}); continue
        if msg.get("type") != "extension_ui_request": continue
        method = msg.get("method"); text = f"{msg.get('title') or ''}\n{msg.get('message') or ''}"
        log.append((method, text[:160].replace("\n", " | ")))
        if method == "select":
            opts = msg.get("options") or []
            labels = [o if isinstance(o, str) else o.get("label") for o in opts]
            choice = next((l for l in labels if re.search("paste", l, re.I)), labels[0] if labels else "")
            send({"type": "extension_ui_response", "id": msg["id"], "value": choice})
        elif method == "notify":
            m = re.search(r"https://\S+", text)
            if m and not url: url = m.group(0)
            if re.search(r"Login failed|Added|Refreshed|cancelled", text, re.I): result = text.strip()
        elif method == "input":
            if re.search("paste", text, re.I):
                paste_prompt = True
                state = parse_qs(urlparse(url).query).get("state", [""])[0] if url else ""
                send({"type": "extension_ui_response", "id": msg["id"],
                      "value": f"http://localhost:1/callback?code=FAKE_CODE_FROM_TEST&state={state}"})
            else:
                send({"type": "extension_ui_response", "id": msg["id"], "cancelled": True})
        elif method == "confirm":
            send({"type": "extension_ui_response", "id": msg["id"], "confirmed": False})
finally:
    proc.kill(); proc.wait(timeout=10)
    err = proc.stderr.read()[-2000:]
    shutil.rmtree(agent_dir, ignore_errors=True)

for entry in log: print("  ui:", entry)
print("url:", (url or "")[:100] + "…"); print("paste prompt:", paste_prompt); print("result:", result)
ok = bool(url) and paste_prompt and result is not None and re.search("Login failed", result) \
    and not re.search("cancel|Unknown OAuth provider", result, re.I)
if not ok:
    print(err); print(f"✗ {provider}: FAILED"); sys.exit(1)
print(f"✓ {provider}: headless paste-back login path works")
