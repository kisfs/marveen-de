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

## Ablauf

1. **Vorbereitung und Abbruch, falls er heute schon gelaufen ist.** Dieser Lauf ist NICHT idempotent (das Protokoll
   ist append-only), ein doppelt zugestellter Prompt würde also zwei Einträge schreiben. Wenn das heutige Protokoll
   schon einen `Day close`-Eintrag hat (oder einen `Napzáró`-Eintrag: der Titel der ungarischen Version, am Tag, an dem
   die Sprache der Installation umgestellt wurde), hör auf und schreib nichts.
   ```bash
PORT="$(sed -n 's/^WEB_PORT=//p' {{INSTALL_DIR}}/.env 2>/dev/null | head -1 | tr -d '"')"; PORT="${PORT:-3420}"
TOKEN="$(cat {{INSTALL_DIR}}/store/.dashboard-token)"
TODAY="$(date +%F)"
curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:$PORT/api/daily-log?agent={{MAIN_AGENT_ID}}&date=$TODAY" \
  | python3 -c "import json,sys; rows=json.load(sys.stdin); print('MAR_LEFUTOTT' if any('Napzáró' in r['content'] or 'Day close' in r['content'] for r in rows) else 'last_ts=%d' % max([r['created_at'] for r in rows] or [0]))"
   ```
   Gib IMMER das Datum an (`date=`): ohne Angabe nimmt der Endpunkt den UTC-Tag, und der wäre zwischen 22:00 und Mitternacht
   schon morgen.

2. **Was seit dem letzten Eintrag passiert ist.** Die Grenze ist das `created_at` des letzten heutigen Protokolleintrags;
   wenn es heute noch keinen Eintrag gibt, der Beginn des heutigen Tages. Die Erinnerungen werden ohne `q` aufgelistet, deshalb aktualisiert die Liste
   `accessed_at` NICHT (die Suche tut es, verwende sie hier nicht).
   ```bash
SINCE=<the last_ts value from step 1; if 0, then: $(date -d "$TODAY 00:00" +%s)>
python3 - "$PORT" "$TOKEN" "$SINCE" <<'PY'
import json, sys, urllib.request, datetime as dt
port, token, since = sys.argv[1], sys.argv[2], int(sys.argv[3])
def get(path):
    req = urllib.request.Request(f'http://localhost:{port}{path}', headers={'Authorization': f'Bearer {token}'})
    return json.load(urllib.request.urlopen(req))
hhmm = lambda t: dt.datetime.fromtimestamp(t).strftime('%H:%M')
uj, frissitett, off = [], [], 0
while True:  # the listing sorts by accessed_at, so we filter on the whole set
    page = get(f'/api/memories?agent={{MAIN_AGENT_ID}}&limit=200&offset={off}')
    rows = page if isinstance(page, list) else page.get('memories', page.get('results', []))
    if not rows: break
    for m in rows:
        if m.get('agent_id') != '{{MAIN_AGENT_ID}}':
            continue
        is_uj = m.get('created_at', 0) > since
        if is_uj:
            uj.append(m)
        elif (m.get('updated_at') or 0) > since:
            frissitett.append(m)
    off += len(rows)
print(f'-- new memories: {len(uj)}')
for m in sorted(uj, key=lambda m: m['created_at']):
    print(f"   {hhmm(m['created_at'])} [{m.get('category')}] {m['content'][:160]!r}")
print(f'-- updated memories: {len(frissitett)}')
for m in sorted(frissitett, key=lambda m: m['updated_at']):
    print(f"   {hhmm(m['updated_at'])} [{m.get('category')}] {m.get('updated_by')} {m['content'][:60]!r} ... {m['content'][-300:]!r}")
cards = [c for c in get('/api/kanban') if (c.get('updated_at') or 0) > since]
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
```bash
python3 -c "
import sqlite3, sys, datetime as dt
since=int(sys.argv[1])
# WARNING: task_runs.ts is in MILLISECONDS, the time column of the other tables is in seconds.
# We exclude the OWN row of this run: the 'fired' row is written at dispatch, before the prompt,
# so it is always in the window, and the run would list itself.
q='''SELECT name, status, COUNT(*), MIN(ts), MAX(ts) FROM task_runs
     WHERE ts > ?*1000 AND name != 'nap-zaro'
     GROUP BY name, status ORDER BY name, status'''
hm=lambda ms: dt.datetime.fromtimestamp(ms/1000).strftime('%H:%M')
for name, st, n, first, last in sqlite3.connect('{{INSTALL_DIR}}/store/claudeclaw.db').execute(q,(since,)):
    print('%-26s %-16s %4d  first %s, last %s' % (name, st, n, hm(first), hm(last)))" "$SINCE"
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
   schreib das auf, keine Null: "0 neue Erinnerungen" stimmt nur, wenn die Abfrage gelungen ist.

3. **Den Eintrag schreiben.** Wenn es 0 neue Erinnerungen, 0 aktualisierte Erinnerungen, 0 verschobene Karten, 0 geänderte
   Skill-Dateien UND in `task_runs` 0 Läufe gibt, die gelaufen sind (gelaufen = die oben genannte Gruppe AUSGELÖST; die
   Abfrage schließt die eigene Zeile dieses Laufs bereits aus, und `skipped-precheck` sowie die anderen Nicht-gelaufen-Status
   zählen hier nicht), schreib trotzdem einen einzeiligen Eintrag
   (`no new items since the last entry`), denn er zeigt, dass der Lauf stattgefunden hat und die Stille
   kein Versäumnis ist. Sonst gruppiere nach Thema, liste nicht Erinnerung für Erinnerung auf: jedes Thema ist ein
   kurzer Absatz, mit der Uhrzeit, dem Ergebnis und der Karten-ID, wenn es eine gibt. Erfinde nichts,
   was nicht in den Erinnerungen oder auf den Karten steht. Den Titel `Day close` aus der Vorlage unten übernimmst du
   wörtlich und übersetzt ihn NICHT: Schritt 1 und 4 suchen genau nach diesem Wort.
   ```bash
python3 -c "import json,sys; print(json.dumps({'agent_id':'{{MAIN_AGENT_ID}}','content':sys.stdin.read()}))" <<'TXT' \
  | curl -s -X POST "http://localhost:$PORT/api/daily-log" -H "Content-Type: application/json" -H "Authorization: Bearer $TOKEN" -d @-
## HH:MM -- Day close (since the last entry: HH:MM)
<summary grouped by topic>
TXT
   ```

4. **Überprüfung.** Ruf das heutige Protokoll erneut ab und prüfe, dass es GENAU einen `Day close`-Eintrag (oder
   `Napzáró`-Eintrag) hat. Wenn es zwei sind, melde das am Ende des Laufs, und lösche den doppelten NICHT eigenmächtig.
