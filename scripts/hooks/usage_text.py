#!/usr/bin/env python3
"""The Claude and Codex quota text of /usage, for every channel (GSLASHCMD1222).

Imported by marveen-commands.py (Telegram, Discord) and run by the dashboard for
a command from Gromzo (src/web/gromzo-commands-live.ts), which has no hook:

    python3 -I -S scripts/hooks/usage_text.py

prints the text. The numbers come from scripts/usage-collect.py. Standard library
only: both callers run it isolated (-I -S).
"""
import json
import os
import subprocess
import sys
import time
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hook_lang import install_lang  # noqa: E402

# LANGDEHOOKS1221: German on an install of the German edition (AGENT_TEXT_LANG=de), else the text as before. The root is
# found as in marveen-commands.py.
DE = install_lang(os.environ.get("MARVEEN_INSTALL_DIR") or os.path.dirname(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))))) == "de"


def tr(hu, de):
    return de if DE else hu


WINDOW_LABELS = [
    ("five_hour", tr("5 órás", "5 Stunden")),
    ("seven_day", tr("heti", "Woche")),
    ("seven_day_opus", tr("Fable/Opus heti", "Fable/Opus Woche")),
    ("seven_day_sonnet", tr("Sonnet heti", "Sonnet Woche")),
]

USAGE_ERROR_REPLY = tr(
    "Nem sikerült lekérdezni a keret-állapotot (a lekérdező script hibára futott). Nézd meg a naplót: progress/commands-hook.log",
    "Der Kontingentstand ließ sich nicht abfragen (das Abfrageskript ist fehlgeschlagen). Sieh im Protokoll nach: progress/commands-hook.log")
USAGE_MISSING_REPLY = tr(
    "Nem sikerült lekérdezni a keret-állapotot: a lekérdező script nincs meg ezen a telepítésen (scripts/usage-collect.py).",
    "Der Kontingentstand ließ sich nicht abfragen: Das Abfrageskript fehlt in dieser Installation (scripts/usage-collect.py).")


def fmt_reset(ts):
    if not ts:
        return tr("ismeretlen", "unbekannt")
    try:
        return time.strftime("%Y-%m-%d %H:%M", time.localtime(float(ts)))
    except Exception:
        return tr("ismeretlen", "unbekannt")


def format_usage(snapshot, now=None):
    # The Claude part is unchanged; the Codex block always follows it, so a
    # missing or failed Codex reading is stated, never silently dropped.
    return f"{format_claude_usage(snapshot)}\n\n{format_codex_usage(snapshot, now)}"


def format_claude_usage(snapshot):
    # ELSOKOR922 D-4 fix-forward: a 403/hianyzo-token eset (a konteneres
    # telepitesen mert eset: "HTTP 403 (env_file token)") korabban csendben
    # esett vissza becslesre, es ha a becsleshez sem volt adat, a valasz
    # nemtmondo "(nincs elerheto adat)" lett -- az auth_error mezo megvolt a
    # snapshotban, csak sosem olvastuk ki. A kvota-sor most VAGY a tenyleges
    # ablak-adatot mutatja, VAGY a konkret okot -- ures valasz sosem.
    c = snapshot.get("claude") or {}
    if not c.get("ok"):
        reason = c.get("error") or c.get("auth_error") or c.get("source") or tr("ismeretlen hiba", "unbekannter Fehler")
        return tr(f"Kvóta: nem mérhető ({reason}).", f"Kontingent: nicht messbar ({reason}).")
    w = c.get("windows") or {}
    lines = [tr("Claude keret-állapot:", "Claude-Kontingent:")]
    for key, label in WINDOW_LABELS:
        win = w.get(key)
        if not win or win.get("used_percent") is None:
            continue
        used = win["used_percent"]
        lines.append(
            tr(f"- {label}: {100 - used:.0f}% van hátra ({used:.0f}% elhasználva), "
            f"megújul: {fmt_reset(win.get('resets_at'))}", f"- {label}: noch {100 - used:.0f} % übrig ({used:.0f} % verbraucht), "
            f"wird zurückgesetzt: {fmt_reset(win.get('resets_at'))}")
        )
    if len(lines) == 1:
        reason = c.get("auth_error") or tr("nincs autoritatív adat, csak becslés lenne, de az sem elérhető", "keine verlässlichen Daten, und auch keine Schätzung verfügbar")
        return tr(f"Kvóta: nem mérhető ({reason}).", f"Kontingent: nicht messbar ({reason}).")
    unseen = [label for key, label in WINDOW_LABELS if key in (c.get("windows_not_seen") or [])]
    if unseen:
        lines.append(tr(f"- Ebből a forrásból nem látszik: {', '.join(unseen)}", f"- In dieser Quelle nicht enthalten: {', '.join(unseen)}"))
    return "\n".join(lines)


CODEX_WINDOW_LABELS = [
    ("five_hour", tr("5 órás", "5 Stunden")),
    ("weekly", tr("heti", "Woche")),
]

CODEX_PLAN_NAMES = {"plus": "ChatGPT Plus", "pro": "ChatGPT Pro", "team": "ChatGPT Team",
                    "business": "ChatGPT Business", "enterprise": "ChatGPT Enterprise",
                    "edu": "ChatGPT Edu", "free": "ChatGPT Free"}


def parse_iso_epoch(value):
    # Codex rollout events carry e.g. "2026-10-14T18:58:10.669Z"; Python < 3.11
    # fromisoformat rejects the trailing Z.
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    except Exception:
        return None


def fmt_age(seconds):
    minutes = max(0, int(seconds // 60))
    if minutes < 60:
        return tr(f"{minutes} perce", f"vor {minutes} Min.")
    hours = minutes // 60
    if hours < 48:
        return tr(f"{hours} órája", f"vor {hours} Std.")
    return tr(f"{hours // 24} napja", f"vor {hours // 24} Tagen")


def format_codex_usage(snapshot, now=None):
    # The Codex numbers are NOT a live query: usage-collect.py reads the last
    # rate_limits event of the newest Codex rollout file (the last Codex
    # run). So the reading's time is always shown, and a window whose reset
    # time has already passed gets no percentage at all: that number belongs
    # to a window that no longer exists.
    now = time.time() if now is None else now
    if "codex" not in snapshot:
        return tr("Codex: nem mérhető (a lekérdezés nem adott Codex-adatot).", "Codex: nicht messbar (die Abfrage lieferte keine Codex-Daten).")
    cx = snapshot.get("codex") or {}
    # Codex never ran on this host: not an error, so not "nem mérhető". Keyed
    # on the collector's reason field, never on its (English) error text.
    if cx.get("reason") == "no_sessions":
        return tr("Codex: ezen a gépen még nem futott, nincs mért adat.", "Codex: lief auf diesem Rechner noch nicht, keine Messdaten.")
    if not cx.get("ok"):
        reason = cx.get("error") or cx.get("source") or tr("ismeretlen hiba", "unbekannter Fehler")
        return tr(f"Codex: nem mérhető ({reason}).", f"Codex: nicht messbar ({reason}).")
    plan = cx.get("plan_type")
    title = tr(f"Codex ({CODEX_PLAN_NAMES.get(plan, f'ChatGPT {plan}')}) keret-állapot", f"Codex-Kontingent ({CODEX_PLAN_NAMES.get(plan, f'ChatGPT {plan}')})") if plan else tr("Codex keret-állapot", "Codex-Kontingent")
    taken = parse_iso_epoch(cx.get("snapshot_at")) if cx.get("snapshot_at") else None
    if taken is None and cx.get("source_file"):
        try:
            taken = os.path.getmtime(cx["source_file"])
        except OSError:
            taken = None
    if taken is None:
        when = tr("az adat ideje ismeretlen", "Zeitpunkt der Daten unbekannt")
    else:
        when = tr(f"adat: {fmt_reset(taken)}, {fmt_age(now - taken)}", f"Stand: {fmt_reset(taken)}, {fmt_age(now - taken)}")
    lines = [tr(f"{title} ({when}, a legutóbbi Codex-futásból, nem élő lekérdezés):", f"{title} ({when}, aus dem letzten Codex-Lauf, keine Live-Abfrage):")]
    windows = cx.get("windows") or {}
    for key, label in CODEX_WINDOW_LABELS:
        win = windows.get(key)
        if not win or win.get("used_percent") is None:
            continue
        resets = win.get("resets_at")
        try:
            expired = resets is not None and float(resets) <= now
        except (TypeError, ValueError):
            expired = False
        if expired:
            lines.append(tr(f"- {label}: nincs friss adat (az ablak lejárt {fmt_reset(resets)}-kor)", f"- {label}: keine aktuellen Daten (das Fenster endete am {fmt_reset(resets)})"))
            continue
        used = win["used_percent"]
        lines.append(
            tr(f"- {label}: {100 - used:.0f}% van hátra ({used:.0f}% elhasználva), "
            f"megújul: {fmt_reset(resets)}", f"- {label}: noch {100 - used:.0f} % übrig ({used:.0f} % verbraucht), "
            f"wird zurückgesetzt: {fmt_reset(resets)}")
        )
    if len(lines) == 1:
        return tr("Codex: nem mérhető (a naplóban nincs 5 órás vagy heti ablak-adat).", "Codex: nicht messbar (im Protokoll stehen keine Daten zum 5-Stunden- oder Wochenfenster).")
    return "\n".join(lines)


def quota(script, timeout):
    """(the text, a log line or None). `timeout` is called for the seconds left:
    whatever it raises is a failed query, as an error of the script is."""
    if not os.path.isfile(script):
        return USAGE_MISSING_REPLY, f"usage-collect.py not found at {script}"
    try:
        # SITEPKGPLANT1104 (Bence 69833): the child python is isolated like the hook (usage-collect.py imports the
        # standard library only)
        out = subprocess.run(["python3", "-I", "-S", script, "--json"], capture_output=True, text=True, timeout=timeout()).stdout
        return format_usage(json.loads(out)), None
    except Exception as e:
        return USAGE_ERROR_REPLY, f"usage-collect failed: {type(e).__name__}"


if __name__ == "__main__":
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    text, why = quota(os.path.join(root, "scripts", "usage-collect.py"), lambda: 20)
    if why:
        print(why, file=sys.stderr)
    print(text)
