# Dream Engine: Bereich 0, Schritt 1, Lesen der 30-Tage-Quelle (Referenzen)

1. Quellen, 30 Tage, JEDER Agent, über das Hilfsprogramm (siehe "Datenzugriff" in der SKILL.md; KEIN `sqlite3`). ZUERST eine Größenprobe, denn das vollständige Lesen kann mehrere hunderttausend Zeichen umfassen (gemessen an einer Flotte mit 14 Agenten: 803 Protokollzeilen, etwa 481.000 Zeichen, dazu etwa 336.000 in kalten Erinnerungen), und eine abgeschnittene Ausgabe wirkt genauso selbstsicher wie eine vollständige. Der Block unten läuft in drei Modi, ersetze das Wort `probe`: `probe` (Größenprobe, Zeilen und Zeichensumme pro Agent, kein Rohtext), `log <agent> <from> <to>` (die Tagesprotokolle eines Durchgangs; die Tage zählen rückwärts, 29 = der 30. Tag, 0 = heute), `cold <agent>` (die kalten Erinnerungen eines Agenten: Lehren, Fehler, Entscheidungen, 300 Zeichen pro Zeile).
```bash
# Size probe: rows and characters per agent, no raw text yet
python3 -I - probe <<'PY'
import datetime, json, subprocess, sys, time
API = ["bash", "{{INSTALL_DIR}}/scripts/marveen-api.sh"]
def api(*args):
    r = subprocess.run(API + list(args), capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise SystemExit(f"ERROR: {' '.join(args)} -> rc={r.returncode} {r.stderr.strip()[:200]}")
    return json.loads(r.stdout)
today = datetime.date.today()
since = int(time.time()) - 2592000  # 30 days, in seconds
def logs(ag, hi, lo):  # days back, hi >= lo (29 = the 30th day back, 0 = today)
    out = []
    for d in range(hi, lo - 1, -1):
        day = (today - datetime.timedelta(days=d)).isoformat()
        out += [(day, e) for e in api("daily-log-read", ag, "--date", day)]
    return out
def listing(ag, tier):  # every row of a tier: 200 a page (the server's cap), each id once, at most 100 pages
    rows, ids, off, moved, last = [], set(), 0, False, None
    for _ in range(100):  # page cap: a helper that always answers a full page must not spin forever
        page = api("memory-list", ag, tier, "--limit", "200", "--offset", str(off), "--json")
        new = page
        if last is not None:  # a later page starts one row back: its first row must be the last row of the page before
            if page and page[0]["id"] == last:
                new = page[1:]
            else:
                moved = True  # the boundary shifted (a row left or came in above it): a row may have been skipped
        for m in new:
            if m["id"] in ids:
                moved = True  # a row came twice: the list moved between pages, so another may have been skipped
            else:
                ids.add(m["id"])
                rows.append(m)
        if len(page) < 200:
            return rows, moved, False
        last, off = page[-1]["id"], off + 199
    return rows, moved, True
def cold(ag):
    rows, moved, capped = listing(ag, "cold")
    keep = sorted((m for m in rows if int(m["created_at"]) > since), key=lambda m: int(m["created_at"]))
    return keep, moved or capped
def cut_note(cut):
    return "| the list moved while paging or hit 100 pages: it may be cut" if cut else ""
mode = sys.argv[1:]
if mode == ["probe"]:
    agents = ["{{MAIN_AGENT_ID}}"] + [a["name"] for a in api("agents-list") if a.get("name") != "{{MAIN_AGENT_ID}}"]
    for ag in agents:
        L = logs(ag, 29, 0)
        C, cut = cold(ag)
        print(ag, "| log rows:", len(L), "chars:", sum(len(e["content"]) for _, e in L),
              "| cold rows:", len(C), "chars:", sum(len(m["content"][:300]) for m in C),
              cut_note(cut))
elif len(mode) == 4 and mode[0] == "log":
    ag, hi, lo = mode[1], int(mode[2]), int(mode[3])
    for day, e in logs(ag, hi, lo):
        print(ag, "|", day, "|", e["content"])
elif len(mode) == 2 and mode[0] == "cold":
    C, cut = cold(mode[1])
    for m in C:
        print(mode[1], "|", m["content"][:300].replace("\n", " "))
    print("cold rows read:", len(C), cut_note(cut))
else:
    raise SystemExit("usage: probe | log <agent> <from> <to> | cold <agent>")
PY
```
   Lies in Durchgängen von höchstens 100.000 Zeichen: ein Durchgang pro Agent (`log <agent> 29 0`, danach `cold <agent>`), und wenn ein Agent allein darüber liegt, pro Woche dieses Agenten (`log <agent> 29 23`, `log <agent> 22 16` und so weiter). Behalte zwischen den Durchgängen nur eine Zeile pro gefundenem Fehler (Datum, Agent, kurze Beschreibung), nicht den Rohtext.
   Die kalten Erinnerungen kommen aus `memory-list`, höchstens 200 Zeilen pro Aufruf, die zuletzt gelesenen zuerst; der Block blättert mit dem Schalter `--offset`, bis eine kurze Seite kommt (höchstens 100 Seiten), jede Seite beginnt eine Zeile zurück (die überlappende Zeile muss die letzte Zeile der vorigen Seite sein), und er zählt jede Zeile einmal. Meldet der Block für einen Agenten, dass sich die Liste beim Blättern verschoben hat oder 100 Seiten erreicht wurden, kann dort eine Zeile übersprungen worden sein: Für diesen Agenten steht in der Ausgabezeile nicht "X of Y", sondern "X cold rows read, the list may be cut", dasselbe kommt in den Abschnitt `## ⚠️ Errors`, und der Bereich kann für diesen Agenten nicht "None" sagen, genau wie bei einem Durchgang, der nicht gelesen wurde.
   Die Ausgabezeile nennt die gelesenen Zeilen von den vorhandenen ("30 days, 803 of 803 log rows, 1129 of 1129 cold rows"). Ein Durchgang, der nicht gelesen werden konnte, kommt in den Abschnitt `## ⚠️ Errors`, mit Nennung des Agenten und der Woche; "None" kann dann für den Bereich nicht geschrieben werden.
   Führt der Inhaber das Protokoll auch anderswo (z. B. in einem Notizen-Vault) und nennt die CLAUDE.md es, lies auch das, mit derselben Durchgangsregel.
