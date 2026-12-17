"""End to end: vibe workers must be served by the account chosen in their parent session.

Runs the real omp TUI in tmux (`/vibe` has no RPC form) with a throwaway agent dir, two fake
ChatGPT accounts and a local mock of the Codex API, so no real account or quota is touched.
On its own omp gives a new session the first account, A. So the check switches the main session
to B before spawning a worker, then to A before sending that same worker a second message.
"""
import base64, json, os, shutil, sqlite3, subprocess, sys, tempfile, threading, time, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ACCOUNTS = {"A": ("acct-aaaa", "a@example.test"), "B": ("acct-bbbb", "b@example.test")}
MODEL = "openai-codex/gpt-5.6-luna"


class Mock:
    def __init__(self):
        self.served = []  # (role, account letter)
        self.paths = []
        mock = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def account(self):
                header = self.headers.get("chatgpt-account-id", "")
                return next((name for name, a in ACCOUNTS.items() if a[0] == header), "?")

            def reply(self, status, content_type, body):
                self.send_response(status)
                self.send_header("content-type", content_type)
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                mock.paths.append("GET " + self.path)
                self.reply(404, "application/json", b"{}")

            def do_POST(self):
                mock.paths.append("POST " + self.path)
                raw = self.rfile.read(int(self.headers.get("content-length", 0)))
                if "/responses" not in self.path:
                    return self.reply(404, "application/json", b"{}")
                if self.headers.get("content-encoding") == "zstd":
                    raw = subprocess.run(["zstd", "-d"], input=raw, capture_output=True, check=True).stdout
                body = json.loads(raw)
                items = body.get("input") or []
                if "vibe_spawn" in {t.get("name") for t in body.get("tools") or []}:
                    role = "main"
                elif "PROBE-WORKER-TASK" in json.dumps(items):
                    role = "worker"
                else:
                    role = "other"
                mock.served.append((role, self.account()))
                self.reply(200, "text/event-stream", sse(tool_call(items) if role == "main" else None))

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}"


def tool_call(items):
    """The vibe tool the mock model calls in answer to the latest PROBE prompt, if not yet called."""
    users = [i for i, item in enumerate(items) if item.get("role") == "user"]
    if not users or any(item.get("type") == "function_call_output" for item in items[users[-1]:]):
        return None
    prompt = json.dumps(items[users[-1]])
    if "PROBE-SPAWN" in prompt:
        return "vibe_spawn", {"cli": "fast", "name": "probe", "prompt": "PROBE-WORKER-TASK: say ok"}
    if "PROBE-SEND" in prompt:
        return "vibe_send", {"session": "probe", "message": "PROBE-WORKER-TASK: say ok again"}
    return None


def sse(call):
    """A Responses API stream: a tool call `(name, arguments)`, or the text "ok"."""
    rid = "resp_" + uuid.uuid4().hex
    events = [{"type": "response.created", "response": {"id": rid, "status": "in_progress"}}]

    def event(kind, **fields):
        events.append({"type": f"response.{kind}", "output_index": 0, **fields})

    if call:
        name, arguments = call
        ident = uuid.uuid4().hex
        item = {"type": "function_call", "id": "fc_" + ident, "call_id": "call_" + ident, "name": name,
                "arguments": json.dumps(arguments), "status": "completed"}
        event("output_item.added", item={**item, "arguments": "", "status": "in_progress"})
        event("function_call_arguments.delta", item_id=item["id"], delta=item["arguments"])
        event("function_call_arguments.done", item_id=item["id"], arguments=item["arguments"])
    else:
        item = {"type": "message", "id": "msg_" + uuid.uuid4().hex, "role": "assistant", "status": "completed",
                "content": [{"type": "output_text", "text": "ok", "annotations": []}]}
        event("output_item.added", item={**item, "content": [], "status": "in_progress"})
        event("content_part.added", content_index=0, item_id=item["id"],
              part={"type": "output_text", "text": "", "annotations": []})
        event("output_text.delta", content_index=0, item_id=item["id"], delta="ok")
    event("output_item.done", item=item)
    events.append({"type": "response.completed", "response": {
        "id": rid, "status": "completed",
        "usage": {"input_tokens": 1, "output_tokens": 1, "total_tokens": 2,
                  "input_tokens_details": {"cached_tokens": 0}}}})
    return "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events).encode()


def fake_jwt(account_id, email):
    part = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip("=")
    return ".".join([part({"alg": "none"}), part({
        "exp": int(time.time()) + 864000,
        "https://api.openai.com/auth": {"chatgpt_account_id": account_id},
        "https://api.openai.com/profile": {"email": email}}), "x"])


def make_agent_dir(base_url):
    agent_dir = tempfile.mkdtemp(prefix="omp-multi-auth-vibe-")
    with open(os.path.join(agent_dir, "config.yml"), "w") as f:
        f.write(f"setupVersion: 3\nupdate:\n  auto: false\ndev:\n  autoqaConsent: denied\n"
                f"modelRoles:\n  default: {MODEL}\n  smol: {MODEL}\n  task: {MODEL}\n")
    with open(os.path.join(agent_dir, "models.yml"), "w") as f:
        f.write(f"providers:\n  openai-codex:\n    baseUrl: {base_url}\n")
    # Let omp create agent.db with its own schema, then add the fake accounts.
    subprocess.run(["omp", "auth-broker", "list"], env={**os.environ, "PI_CODING_AGENT_DIR": agent_dir},
                   cwd=agent_dir, capture_output=True, timeout=60)
    db_path = os.path.join(agent_dir, "agent.db")
    if not os.path.exists(db_path):
        subprocess.run(["omp", "--mode", "rpc", "--no-extensions", "--no-session"], input="", text=True,
                       env={**os.environ, "PI_CODING_AGENT_DIR": agent_dir, "OPENROUTER_API_KEY": "dummy"},
                       cwd=agent_dir, capture_output=True, timeout=60)
    db = sqlite3.connect(db_path)
    for account_id, email in ACCOUNTS.values():
        data = {"access": fake_jwt(account_id, email), "refresh": "fake", "expires": (int(time.time()) + 864000) * 1000,
                "accountId": account_id, "orgId": account_id, "email": email}
        db.execute("insert into auth_credentials(provider, credential_type, data, identity_key) values(?,?,?,?)",
                   ("openai-codex", "oauth", json.dumps(data), f"email:{email}|org:{account_id}"))
    db.commit()
    db.close()
    return agent_dir


class Tui:
    def __init__(self, agent_dir):
        self.socket = f"omp-multi-auth-{os.getpid()}"
        env = {"PI_CODING_AGENT_DIR": agent_dir, "PI_CODEX_WEBSOCKET": "0", "OPENROUTER_API_KEY": "dummy"}
        command = ["env", *[f"{k}={v}" for k, v in env.items()], "omp", "--no-extensions", "--no-skills",
                   "--no-rules", "--no-lsp", "--no-title", "--model", MODEL,
                   "--extension", os.path.join(ROOT, "extensions", "multi-auth.ts")]
        self.tmux("new-session", "-d", "-s", "t", "-x", "160", "-y", "50", "-c", agent_dir,
                  " ".join(command))

    def tmux(self, *args):
        return subprocess.run(["tmux", "-L", self.socket, *args], capture_output=True, text=True).stdout

    def screen(self):
        return self.tmux("capture-pane", "-p", "-t", "t")

    def wait_for(self, check, what, timeout=60):
        deadline = time.time() + timeout
        while time.time() < deadline:
            if check():
                return
            time.sleep(0.5)
        raise AssertionError(f"timed out waiting for {what}. Screen:\n{self.screen()}")

    def enter(self, text):
        self.tmux("send-keys", "-t", "t", "-l", text)
        time.sleep(0.5)
        self.tmux("send-keys", "-t", "t", "Enter")

    def close(self):
        self.tmux("kill-server")


def main():
    if not shutil.which("tmux"):
        print("SKIP: tmux not found")
        return
    mock = Mock()
    agent_dir = make_agent_dir(mock.url)
    tui = Tui(agent_dir)
    try:
        tui.wait_for(lambda: "gpt" in tui.screen().lower(), "the omp prompt")
        time.sleep(2)
        for prompt, account in (("/vibe PROBE-SPAWN", "B"), ("PROBE-SEND", "A")):
            email = ACCOUNTS[account][1]
            tui.enter(f"/multi-auth switch {email}")
            tui.wait_for(lambda: f"now uses {email}" in tui.screen(), "the switch confirmation")
            before = len(mock.served)
            tui.enter(prompt)
            tui.wait_for(lambda: any(r == "worker" for r, _ in mock.served[before:]), "a worker request")
            time.sleep(3)  # let the turn and the worker's result settle
            served = mock.served[before:]
            print(f"chose {account}, served (role, account): {served}")
            assert {a for r, a in served if r == "main"} == {account}, "main session left the chosen account"
            workers = sorted({a for r, a in served if r == "worker"})
            assert workers == [account], f"vibe worker was served by account {workers}, not the chosen {account}"
        print("OK: vibe worker used the account chosen in its parent session")
    except AssertionError:
        print("requests seen by the mock:", mock.paths[-12:], file=sys.stderr)
        raise
    finally:
        tui.close()
        mock.server.shutdown()
        shutil.rmtree(agent_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
