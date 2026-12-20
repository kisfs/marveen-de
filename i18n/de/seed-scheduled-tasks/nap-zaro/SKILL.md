---
name: nap-zaro
description: Abendlicher Tagesabschluss. Schreibt ins Tagesprotokoll, was seit dem letzten Eintrag passiert ist (neue Erinnerungen, verschobene Karten), damit Nachmittag und Abend nicht im Protokoll fehlen.
---

# Tagesabschluss-Eintrag im Tagesprotokoll

## Warum es diesen Lauf gibt

Das Tagesprotokoll schreiben die nächtlichen und morgendlichen Läufe (dream-engine, reggeli-napindito), daher endet der Tag
im Protokoll am Mittag, obwohl auch am Nachmittag und Abend gearbeitet wird (NAPLODELUTAN916,
gemessen 2026-09-12..16: an keinem Tag gab es einen Eintrag nach 12:45). Die Information ging nicht
verloren, sie ist nur zwischen den Erinnerungen und dem Kanban verstreut. Dieser Lauf sammelt sie einmal am Tag und
schreibt sie in einen Eintrag.

**Stiller Lauf: er schickt KEINE Nachricht an den konfigurierten Kanal, AUCH DANN NICHT, wenn am Anfang des Prompts
eine Zustellanweisung steht** (z. B. "Send the result to <channel>"). Das Produkt dieses Laufs ist ein
`POST /api/daily-log`-Schreibvorgang, keine Nachricht, und in den Schritten 3-4 gibt es nicht einmal einen Berichtsschritt.
Dieser Absatz verweist bewusst NICHT auf `task-config.json`: ein Update ersetzt die beiden Dateien
getrennt, und die vom Inhaber bearbeitete Config (Zeitplan, `enabled`) kann den alten
`"type"`-Wert behalten, während diese Datei aktualisiert wird. Deshalb muss dieser Text die Stille selbst festlegen,
unabhängig davon, was die Config sagt. (Die andere Richtung, ein echter Abendbericht an den
Inhaber, ist vertretbar, bräuchte aber auch einen Berichtsschritt im Skill, und das ist eine Produktentscheidung,
keine Dokumentationskorrektur.)

## Datenzugriff: die Dashboard-API, über den Helfer

Jedes Datum kommt über den Helfer `bash {{INSTALL_DIR}}/scripts/marveen-api.sh <verb>`; der Helfer
liest den Token selbst, er kommt nie auf eine Kommandozeile, und auch den Port ermittelt der Helfer. Der Exit-Code
des Helfers: 0 in Ordnung, 1 der Server hat einen Fehler geliefert, 2 falscher Aufruf, 3 das Dashboard hat nicht geantwortet. Die
`python3 -I -`-Blöcke halten beim ersten Code ungleich 0 mit einer `ERROR: ...`-Zeile an: dieser Speicher ist dann NICHT
gemessen, und der Eintrag sagt das, statt Null zu schreiben. Die Verben, die dieser Lauf verwendet:
- `daily-log-read <agent> --date YYYY-MM-DD`: die Protokolleinträge dieses Tages, eine rohe JSON-Liste
  (`content`, `created_at` in Sekunden);
- `memory-list <agent> <hot|warm|cold|shared> --limit 200 --offset <n> --json`: die Erinnerungen einer Stufe,
  höchstens 200 pro Seite (die Obergrenze des Servers), mit `--offset` bekommst du die nächste Seite;
- `kanban-list --json`: die nicht archivierten Karten, mit allen Feldern;
- `task-runs --since <s> [--limit <n>]`: die Läufe der geplanten Aufgaben;
- `daily-log <agent> <file>`: ein neuer Protokolleintrag, der Text AUS EINER DATEI.

## Ablauf

1. **Vorbereitung und Abbruch, falls er heute schon gelaufen ist.** Dieser Lauf ist NICHT idempotent (das Protokoll
   ist append-only), ein doppelt zugestellter Prompt würde also zwei Einträge schreiben. Wenn das heutige Protokoll
   schon einen `Day close`-Eintrag hat (oder einen `Napzáró`-Eintrag: der Titel der ungarischen Version, am Tag, an dem
   die Sprache der Installation umgestellt wurde), hör auf und schreib nichts.
   ```bash
TODAY="$(date +%F)"
bash {{INSTALL_DIR}}/scripts/marveen-api.sh daily-log-read {{MAIN_AGENT_ID}} --date "$TODAY" \
  | python3 -c "import json,sys; rows=json.load(sys.stdin); print('MAR_LEFUTOTT' if any('Napzáró' in r['content'] or 'Day close' in r['content'] for r in rows) else 'last_ts=%d' % max([r['created_at'] for r in rows] or [0]))"
   ```
   Gib IMMER das Datum an (`--date "$TODAY"`): so sind das Lesen des Protokolls und das `TODAY` aus Schritt 2 sicher
   derselbe Tag. Ist die Ausgabe weder `MAR_LEFUTOTT` noch `last_ts=...` (der Helfer hat eine `FAIL`-Zeile
   ausgegeben, und python hat kein JSON bekommen), hör auf: das heutige Protokoll ist nicht gemessen, und schreib KEINEN
   Eintrag, denn du kannst nicht wissen, ob der Lauf schon stattgefunden hat.

2. **Was seit dem letzten Eintrag passiert ist.** Die Grenze ist das `created_at` des letzten heutigen Protokolleintrags;
   wenn es heute noch keinen Eintrag gibt, der Beginn des heutigen Tages. Die Erinnerungen werden ohne `q` aufgelistet, deshalb aktualisiert die Liste
   `accessed_at` NICHT (die Suche tut es, verwende sie hier nicht). Die Liste läuft Stufe für Stufe (das Verb
   `memory-list` verlangt eine Stufe), alle vier Stufen, seitenweise.
   ```bash
SINCE=<the last_ts value from step 1; if 0, then: $(date -d "$TODAY 00:00" +%s)>
SINCE="$SINCE" python3 -I - <<'PY'
import datetime as dt, json, os, subprocess, time
API = ["bash", "{{INSTALL_DIR}}/scripts/marveen-api.sh"]
def api(*args):
    r = subprocess.run(API + list(args), capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise SystemExit(f"ERROR: {' '.join(args)} -> rc={r.returncode} {r.stderr.strip()[:200]}")
    return json.loads(r.stdout)
MAIN = "{{MAIN_AGENT_ID}}"
since = int(os.environ.get("SINCE") or 0)  # seconds, from step 1
if since <= 0:
    since = int(time.mktime(dt.date.today().timetuple()))
    print("WARNING: no SINCE, measuring from the start of today")
hhmm = lambda t: dt.datetime.fromtimestamp(t).strftime('%H:%M')
def listing(tier):  # every row of a tier: 200 a page (the server's cap), each id once, at most 100 pages
    rows, ids, off, moved, last = [], set(), 0, False, None
    for _ in range(100):  # page cap: a helper that always answers a full page must not spin forever
        page = api("memory-list", MAIN, tier, "--limit", "200", "--offset", str(off), "--json")
        new = page
        if last is not None:  # a later page starts one row back: its first row must be the last row of the page before
            if page and page[0]["id"] == last:
                new = page[1:]
            else:
                moved = True  # the boundary shifted: a row may have been skipped
        for m in new:
            if m["id"] in ids:
                moved = True  # a row came twice: the list moved between pages
            else:
                ids.add(m["id"])
                rows.append(m)
        if len(page) < 200:
            return rows, moved, False
        last, off = page[-1]["id"], off + 199
    return rows, moved, True
uj, frissitett = [], []
for tier in ("hot", "warm", "cold", "shared"):  # the listing sorts by accessed_at, so we filter on the whole set
    rows, moved, capped = listing(tier)
    if moved:
        print(f"WARNING: {tier}: the list moved while paging, a row may have been skipped")
    if capped:
        print(f"TRUNCATED: {tier}: reached 100 pages, {len(rows)} rows read")
    for m in rows:
        if m.get('agent_id') != MAIN:
            continue
        if (m.get('created_at') or 0) > since:
            uj.append(m)
        elif (m.get('updated_at') or 0) > since:
            frissitett.append(m)
print(f'-- new memories: {len(uj)}')
for m in sorted(uj, key=lambda m: m['created_at']):
    print(f"   {hhmm(m['created_at'])} [{m.get('category')}] {m['content'][:160]!r}")
print(f'-- updated memories: {len(frissitett)}')
for m in sorted(frissitett, key=lambda m: m['updated_at']):
    print(f"   {hhmm(m['updated_at'])} [{m.get('category')}] {m.get('updated_by')} {m['content'][:60]!r} ... {m['content'][-300:]!r}")
cards = [c for c in api("kanban-list", "--json") if (c.get('updated_at') or 0) > since]
print(f'-- moved cards: {len(cards)}')
for c in sorted(cards, key=lambda c: c['updated_at']):
    print(f"   {hhmm(c['updated_at'])} {c['id'][:8]} {c.get('status')} {(c.get('title') or '')[:70]!r}")
PY
   ```
   **Dritter Speicher: die geänderten Skill- und Aufgabendateien.** Der erste Live-Lauf (2026-09-16 21:47)
   hat es gezeigt: Erinnerungen und Karten ergaben NULL, obwohl in der Zwischenzeit zwei Skill-Patches und eine Registry-Korrektur
   stattgefunden hatten, die nur als Dateiänderungen Spuren hinterließen. Liste deshalb auch diese auf:
```bash
find ~/.claude/skills ~/.claude/scheduled-tasks {{INSTALL_DIR}}/.claude/skills -name 'SKILL.md' -newermt "@$SINCE" 2>/dev/null
```
   Wenn deine Arbeit auch in eine andere dauerhafte Registry-Datei schreibt (z. B. eine Befund-Registry unter `store/`), prüfe
   auch diese anhand ihrer Änderungszeit. Liste die sich schnell ändernden Zustandsdateien (`*-state.json`) nicht auf.

   **Vierter Speicher: die Tabelle `task_runs`, SONST IST HEARTBEAT-ARBEIT STRUKTURELL
   UNSICHTBAR.** Ein stiller Heartbeat-Lauf schreibt per Definition keine Erinnerung (kein neuer Befund),
   verschiebt keine Karte (Level 1 = nur melden) und ändert keine Skill-Datei (die Patches warten
   auf Freigabe). Seine einzige Spur ist die Zustandsdatei, die der Absatz oben AUSDRÜCKLICH ausschließt, also
   fällt genau die Arbeit, von der es am meisten gibt, aus dem Protokoll heraus. Das ist derselbe Fehlertyp wie die
   NAPLODELUTAN916-Lücke, für die es diesen Lauf gibt, nur ist der blinde Fleck jetzt nicht die Tageszeit, sondern die
   ART der Arbeit. Der Ausschluss der Zustandsdatei kann bleiben: **liste nicht die Datei auf, liste den LAUF auf.**
   Die Läufe kommen aus der Dashboard-API, über das Verb `task-runs` (`--since` in Sekunden, das Feld `ts`
   der Antwort in Millisekunden); öffne die Datenbank (`store/claudeclaw.db`) NICHT direkt, weder
   mit dem Befehl `sqlite3` noch mit dem python-Modul `sqlite3`: der Befehl ist nicht auf jedem Rechner vorhanden,
   und das Governance-Gate verbietet es. Der Block hält beim ersten Exit-Code ungleich 0 mit einer
   `ERROR: ...`-Zeile an; gibt er eine `TRUNCATED:`-Zeile aus, ist die Liste unvollständig, und der Eintrag sagt das.
```bash
SINCE="$SINCE" python3 -I - <<'PY'
import datetime as dt, json, os, subprocess, time
from collections import defaultdict
API = ["bash", "{{INSTALL_DIR}}/scripts/marveen-api.sh"]
def api(*args):
    r = subprocess.run(API + list(args), capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise SystemExit(f"ERROR: {' '.join(args)} -> rc={r.returncode} {r.stderr.strip()[:200]}")
    return json.loads(r.stdout)
since = int(os.environ.get("SINCE") or 0)  # seconds, from step 1
if since <= 0:
    since = int(time.mktime(dt.date.today().timetuple()))
    print("WARNING: no SINCE, measuring from the start of today")
d = api("task-runs", "--since", str(since), "--limit", "5000")
if d.get("truncated"):
    print("TRUNCATED: more than 5000 runs, a narrower window is needed")
# WARNING: the run ts is in MILLISECONDS (as stored), every other time here is in seconds.
# This round's OWN rows are left out: its 'fired' row is written at dispatch, before the prompt,
# so it is always in the window, and the round would list itself.
groups = defaultdict(list)
for r in d.get("runs", []):
    if r.get("name") == "nap-zaro":
        continue
    groups[(r.get("name"), r.get("status"))].append(int(r["ts"]))
hm = lambda ms: dt.datetime.fromtimestamp(ms / 1000).strftime("%H:%M")
print(f"-- task runs: {len(d.get('runs', []))} rows, {len(groups)} name-status pairs")
for (name, st), ts in sorted(groups.items(), key=lambda kv: (str(kv[0][0]), str(kv[0][1]))):
    print("%-26s %-16s %4d  first %s, last %s" % (name, st, len(ts), hm(min(ts)), hm(max(ts))))
PY
```
   Das zeigt, WELCHER Lauf im Fenster gelaufen ist, auch wenn er nichts geschrieben hat. Eine Zeile
   fasst ein Name-Status-Paar zusammen: ihre Zeiten sind das erste und das letzte Vorkommen, die Zeiten der
   Läufe dazwischen zeigt sie nicht.
   Die `status`-Liste ist OFFEN: der Runner kann später neue Werte schreiben. Lass einen unbekannten Wert nicht weg
   und rate nicht, schreib ihn mit seinem Namen aus. Die bekannten Werte fallen in zwei Gruppen:
   - **Der Lauf WURDE AUSGELÖST (das zählt als Lauf):** `fired`, `fired_late`, `fired_busy` und
     `sent-direct` (eine ohne Agentenlauf zugestellte Zusammenfassung). Die Auslösung beweist nicht, dass der
     Lauf auch bis zum Ende durchgelaufen ist: bei `fired_busy` ging der Prompt in einen beschäftigten Pane, ob die Zustellung unversehrt ankam,
     ist fraglich, und eine Auslösung kann später auch durch eine `lost`-Zeile abgeschlossen werden.
   - **Ist NICHT gelaufen:** `skipped`, `skipped-precheck`, `skipped-desktop-lock`, `missed`, `error`,
     `lost`, `lost-giveup`, `missing-retrying`.
   Keiner davon lässt sich für sich allein als "verpasster Slot" lesen. `missed` und `fired_late` sind Rückkehr-Stempel,
   die gemeinsam am ENDE eines Ausfalls entstehen, und ihr Zeitstempel ist der Zeitpunkt der Rückkehr, nicht der des
   verpassten Slots. **Achte gesondert auf die `skipped-precheck`-Zeilen: ein Lauf, der häufig startet und mit einem Vorfilter arbeitet,
   ÜBERFLUTET die Ausgabe damit** (gemessen auf einer Installation am 2026-10-12, Sieben-Stunden-
   Fenster: 211 `skipped-precheck`-Zeilen von einem einzigen Lauf gegenüber 28 `fired`-Zeilen von einem anderen).
   Damit der Eintrag lesbar bleibt, erwähne diese zusammengefasst.

   Wenn die Form der Antwort von dem abweicht, was das Skript erwartet (eine Fehlermeldung, eine leere Liste statt der erwarteten Daten),
   schreib das auf, keine Null: "0 neue Erinnerungen" stimmt nur, wenn die Abfrage gelungen ist. Nach einer `ERROR:`-Zeile
   gilt dieser Speicher im Eintrag als "nicht gemessen", nicht als "0".

3. **Den Eintrag schreiben.** Wenn es 0 neue Erinnerungen, 0 aktualisierte Erinnerungen, 0 verschobene Karten, 0 geänderte
   Skill-Dateien UND in `task_runs` 0 Läufe gibt, die gelaufen sind (gelaufen = die oben genannte Gruppe AUSGELÖST; die
   Abfrage schließt die eigene Zeile dieses Laufs bereits aus, und `skipped-precheck` sowie die anderen Nicht-gelaufen-Status
   zählen hier nicht), schreib trotzdem einen einzeiligen Eintrag
   (`no new items since the last entry`), denn er zeigt, dass der Lauf stattgefunden hat und die Stille
   kein Versäumnis ist. Sonst gruppiere nach Thema, liste nicht Erinnerung für Erinnerung auf: jedes Thema ist ein
   kurzer Absatz, mit der Uhrzeit, dem Ergebnis und der Karten-ID, wenn es eine gibt. Erfinde nichts,
   was nicht in den Erinnerungen oder auf den Karten steht. Den Titel `Day close` aus der Vorlage unten übernimmst du
   wörtlich und übersetzt ihn NICHT: Schritt 1 und 4 suchen genau nach diesem Wort.
   Schreib den Text des Eintrags zuerst mit dem Write-Tool in die Datei `{{INSTALL_DIR}}/api-naplo.txt` (Text
   kommt nie auf eine Kommandozeile), in dieser Form:
   ```
   ## HH:MM -- Day close (since the last entry: HH:MM)
   <summary grouped by topic>
   ```
   Schick ihn dann ab:
   ```bash
bash {{INSTALL_DIR}}/scripts/marveen-api.sh daily-log {{MAIN_AGENT_ID}} {{INSTALL_DIR}}/api-naplo.txt
   ```
   Nach einem erfolgreichen Senden leert der Helfer die Datei, und bei einer leeren Datei bricht er mit einem Fehler ab: ein
   versehentliches zweites Senden schreibt so keinen zweiten Eintrag. Ist der Exit-Code 3 (das Dashboard hat
   nicht geantwortet), kann die Anfrage schon rausgegangen sein: schick sie NICHT noch einmal, lies zuerst das Protokoll zurück, wie in
   Schritt 4.

4. **Überprüfung.** Ruf das heutige Protokoll erneut ab und prüfe, dass es GENAU einen `Day close`-Eintrag (oder
   `Napzáró`-Eintrag) hat. Wenn es zwei sind, melde das am Ende des Laufs, und lösche den doppelten NICHT eigenmächtig.
   ```bash
bash {{INSTALL_DIR}}/scripts/marveen-api.sh daily-log-read {{MAIN_AGENT_ID}} --date "$TODAY" \
  | python3 -c "import json,sys; print('day close entries:', sum(1 for r in json.load(sys.stdin) if 'Napzáró' in r['content'] or 'Day close' in r['content']))"
   ```
