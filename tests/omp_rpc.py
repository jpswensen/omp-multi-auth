"""Drive `omp --mode rpc` with this extension loaded, in a throwaway agent dir."""
import json, os, queue, re, shutil, subprocess, tempfile, threading, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def ui_text(msg):
    return f"{msg.get('title') or ''}\n{msg.get('message') or ''}"


class OmpRpc:
    def __init__(self, env=None):
        self.agent_dir = tempfile.mkdtemp(prefix="omp-multi-auth-rpc-")
        full_env = {**os.environ, "PI_CODING_AGENT_DIR": self.agent_dir,
                    "OPENROUTER_API_KEY": os.environ.get("OPENROUTER_API_KEY", "dummy-key-so-rpc-starts"),
                    **(env or {})}
        # stderr goes to a file: an undrained pipe blocks omp once it fills.
        self._stderr = tempfile.TemporaryFile(mode="w+")
        self.proc = subprocess.Popen(
            ["omp", "--mode", "rpc", "--no-extensions", "--no-skills", "--no-rules", "--no-lsp", "--no-session",
             "--extension", os.path.join(ROOT, "extensions", "multi-auth.ts")],
            cwd=self.agent_dir, env=full_env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=self._stderr, text=True, bufsize=1)
        # Read stdout on a thread. select() on the pipe misses lines that readline() already
        # buffered when omp writes several JSON lines at once, which stalls the reader.
        self._lines = queue.Queue()
        threading.Thread(target=self._pump, daemon=True).start()
        self.log = []

    def _pump(self):
        for raw in self.proc.stdout:
            self._lines.put(raw)
        self._lines.put(None)

    def send(self, obj):
        self.proc.stdin.write(json.dumps(obj) + "\n")
        self.proc.stdin.flush()

    def respond(self, msg, **fields):
        self.send({"type": "extension_ui_response", "id": msg["id"], **fields})

    def messages(self, timeout):
        """Yield parsed messages until `timeout` seconds pass or omp exits."""
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                line = self._lines.get(timeout=1)
            except queue.Empty:
                continue
            if line is None:
                return
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if msg.get("type") == "extension_ui_request":
                self.log.append((msg.get("method"), ui_text(msg)[:160].replace("\n", " | ")))
            yield msg

    def wait_ready(self, timeout=60):
        for msg in self.messages(timeout):
            if msg.get("type") == "ready":
                return
        raise AssertionError("omp did not report ready")

    def command(self, text, answers=(), until=r".", timeout=60):
        """Run a slash command. Dialogs are answered in order by `answers` (functions of the
        request returning response fields); returns notify texts up to the first matching `until`."""
        answers = list(answers)
        self.send({"id": text, "type": "prompt", "message": text})
        notes = []
        for msg in self.messages(timeout):
            if msg.get("type") != "extension_ui_request":
                continue
            method = msg.get("method")
            if method in ("select", "input", "confirm", "editor"):
                if not answers:
                    raise AssertionError(f"{text}: unexpected {method} dialog: {ui_text(msg)!r}")
                self.respond(msg, **answers.pop(0)(msg))
            elif method == "notify":
                notes.append(ui_text(msg).strip())
                if re.search(until, notes[-1]):
                    return notes
        raise AssertionError(f"{text}: no notify matching {until!r}; got {notes}")

    def close(self):
        """Stop omp, delete the agent dir, return the tail of stderr."""
        self.proc.kill()
        self.proc.wait(timeout=10)
        self._stderr.seek(0)
        err = self._stderr.read()[-2000:]
        shutil.rmtree(self.agent_dir, ignore_errors=True)
        return err


def choose(pattern):
    """Answer a select dialog with the first option whose label matches `pattern`."""
    def answer(msg):
        labels = [o if isinstance(o, str) else o.get("label") for o in msg.get("options") or []]
        hit = next((label for label in labels if re.search(pattern, label or "", re.I)), None)
        if hit is None:
            raise AssertionError(f"no option matching {pattern!r} in {labels}")
        return {"value": hit}
    return answer


def type_text(value):
    return lambda _msg: {"value": value}


def confirm(yes=True):
    return lambda _msg: {"confirmed": yes}
