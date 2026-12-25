#!/usr/bin/env python3
"""LANGDEHOOKS1221: on a German install (AGENT_TEXT_LANG=de in .env, .lang=en) the Telegram/Slack texts are German;
a Hungarian and an unset install keep the Hungarian text. Runs the real hooks against a local Bot API stub."""
import http.server, json, os, re, shutil, subprocess, sys, tempfile, threading

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sent, fails = [], []


class Api(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        sent.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        body = b'{"ok":true,"result":{"message_id":7}}'
        self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


def check(name, ok, got=""):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f"  got: {got!r}"))
    if not ok:
        fails.append(name)


def install(key, lang):
    root = tempfile.mkdtemp()
    shutil.copytree(os.path.join(REPO, "scripts", "hooks"), os.path.join(root, "scripts", "hooks"))
    sd = os.path.join(root, ".claude", "channels", "telegram")
    os.makedirs(sd)
    open(os.path.join(sd, ".env"), "w").write("TELEGRAM_BOT_TOKEN=1:x\n")
    if key is not None:
        open(os.path.join(root, ".env"), "w").write(f"OWNER_NAME=A B\nAGENT_TEXT_LANG={key}\n")
    if lang:
        open(os.path.join(root, ".lang"), "w").write(lang + "\n")
    return root, sd


srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Api)
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{srv.server_port}"


def run(root, sd, hook, event, **env):
    e = {k: v for k, v in os.environ.items() if k not in ("MARVEEN_LANG", "MARVEEN_ROOT")}
    e.update(TELEGRAM_STATE_DIR=sd, TELEGRAM_API_BASE=BASE, **env)
    return subprocess.run([sys.executable, "-I", "-S", os.path.join(root, "scripts", "hooks", hook)],
                          input=json.dumps(event), env=e, capture_output=True, text=True)


PROMPT = '<channel source="plugin:telegram:telegram" chat_id="5" message_id="9">hallo</channel>'
for label, key, lang, env, want, stop in (
    ("de install", "de", "en", {}, "Ich arbeite daran", "PFLICHT"),
    ("de install, quoted key", '"de"', "en", {}, "Ich arbeite daran", "PFLICHT"),
    ("de install, MARVEEN_LANG=en exported", "de", "en", {"MARVEEN_LANG": "en"}, "Ich arbeite daran", "PFLICHT"),
    ("en install", "en", "en", {}, "Working on it", "MANDATORY"),
    ("hu install", "hu", "hu", {}, "Dolgozom rajta", "KÖTELEZŐ"),
    ("no key, no .lang", None, None, {}, "Dolgozom rajta", "KÖTELEZŐ"),
):
    root, sd = install(key, lang)
    sent.clear()
    run(root, sd, "telegram_progress.py", {"prompt": PROMPT, "session_id": "s"}, **env)
    check(f"{label}: placeholder", len(sent) == 1 and want in sent[0]["text"], sent)
    r = run(root, sd, "telegram_progress_clear.py", {"session_id": "s"}, **env)
    check(f"{label}: stop instruction", stop in json.loads(r.stdout or '{"reason":""}')["reason"], r.stdout + r.stderr)
    shutil.rmtree(root)

HU = re.compile(r"[őűŐŰ]|\b(nem|ügynök|válasz|keret|elhasználva)\b")
root, sd = install("de", "en")
code = r'''
import sys, os, json, importlib.util
h = sys.argv[1]
def load(f):
    s = importlib.util.spec_from_file_location("m", os.path.join(h, f)); m = importlib.util.module_from_spec(s); s.loader.exec_module(m); return m
c = load("marveen-commands.py"); u = load("usage_text.py"); l = load("login-lost-alert.py")
snap = {"claude": {"ok": True, "windows_not_seen": ["seven_day_opus"], "windows": {k: {"used_percent": 20, "resets_at": 9e9} for k, _ in u.WINDOW_LABELS}},
        "codex": {"ok": True, "plan_type": "plus", "snapshot_at": "2026-12-21T10:00:00Z", "windows": {"five_hour": {"used_percent": 1, "resets_at": 1}, "weekly": {"used_percent": 5, "resets_at": 9e9}}}}
print(u.format_usage(snap)); print(u.format_usage({})); print(u.format_usage({"codex": {"reason": "no_sessions"}}))
print(c.DASHBOARD_DOWN_REPLY.format(name="x", why="y")); print(u.USAGE_ERROR_REPLY); print(u.USAGE_MISSING_REPLY)
print(c.DEFERRED_TIMEOUT_REPLY.format(name="x", secs=90)); print(c.DEFERRED_SPAWN_FAILED_REPLY.format(name="x"))
print(c.MIDTURN_CONTEXT.format(names="/a")); print(l.ACTION)
for f in ("slack_progress.py", "slack_progress_clear.py", "slack_progress_watchdog.py"):
    m = load(f); assert m.lang(sys.argv[2]) == "de", f; print(list(m.TEXTS["de"].values())[0])
w = load("telegram_progress_watchdog.py"); print(w.ERROR_TEXTS[w.install_lang(sys.argv[3])], w.OUTAGE_TEXTS[w.install_lang(sys.argv[3])])
'''
env = {k: v for k, v in os.environ.items() if k not in ("MARVEEN_LANG", "MARVEEN_ROOT", "MARVEEN_INSTALL_DIR")}
r = subprocess.run([sys.executable, "-c", code, os.path.join(root, "scripts", "hooks"), sd, root], capture_output=True, text=True, env=env)
check("de install: commands, alerts, slack, watchdog load", r.returncode == 0, r.stderr)
check("de install: no Hungarian left in them", not HU.search(r.stdout) and "Kontingent" in r.stdout, r.stdout)
if "-v" in sys.argv:
    print(r.stdout)
shutil.rmtree(root)
print("RESULT:", "ALL PASS" if not fails else f"{len(fails)} FAILED")
sys.exit(1 if fails else 0)
