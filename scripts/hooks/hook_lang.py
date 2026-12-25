"""LANGDEHOOKS1221: the language of the texts the Python hooks and daemons send.

A German install has AGENT_TEXT_LANG=de in its .env, while its `.lang` says en (install.sh LANGFALLBACKEN1209: the
readers of `.lang` know hu|en only). So the key is asked FIRST, and only an exact `de` means German, the same rule as
ownerTextLang() in src/web/agent-text-lang.ts and seed_lang() in scripts/lib/seed-lang.sh. Everything else is decided as
before: MARVEEN_LANG, then `.lang`, then hu. Standard library only (the hooks run with python3 -I -S); never raises.
"""
import os

_HERE_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def _read(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except Exception:
        return ""


def _key(root):
    """AGENT_TEXT_LANG of <root>/.env, the last line wins, one pair of quotes removed; "" when not set."""
    v = ""
    for line in _read(os.path.join(root, ".env")).splitlines():
        k, sep, val = line.strip().partition("=")
        if sep and k.strip() == "AGENT_TEXT_LANG":
            val = val.strip()
            if len(val) >= 2 and val[0] == val[-1] and val[0] in "\"'":
                val = val[1:-1]
            v = val
    return v


def _roots(start):
    """`start` and its parents (a state dir is <root>/.claude/channels/telegram or below <root>/agents/<name>)."""
    d = os.path.abspath(start)
    for _ in range(7):
        yield d
        parent = os.path.dirname(d)
        if parent == d:
            return
        d = parent


def install_lang(start=None):
    """hu | en | de. `start`: the install root or a state dir below it; without it, or when nothing is found there
    (the legacy ~/.claude/channels state dir), the install this file belongs to."""
    roots = list(_roots(start)) if start else []
    if _HERE_ROOT not in roots:
        roots.append(_HERE_ROOT)
    for r in roots:
        k = _key(r)
        if k:
            if k == "de":
                return "de"
            break
    v = (os.environ.get("MARVEEN_LANG") or "").strip().lower()
    if v in ("hu", "en"):
        return v
    for r in roots:
        v = _read(os.path.join(r, ".lang")).strip().lower()
        if v in ("hu", "en"):
            return v
    return "hu"
