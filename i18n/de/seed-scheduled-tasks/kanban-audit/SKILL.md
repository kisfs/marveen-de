---
name: kanban-audit
description: Kanban-Board-Audit alle 4 Stunden. Aufräumen (erledigte Karten, die älter als 7 Tage sind, archivieren) + Nachverfolgung festgefahrener Aufgaben (begonnen, seitdem nicht bewegt -> den Zuständigen anpingen).
---

# Kanban-Audit alle 4 Stunden

## Wann es läuft
- 8:00, 12:00, 16:00, 20:00 (kanban-audit cron 0 8,12,16,20)

## Autonomiestufe (über die Config gesteuert, PFLICHT, ZUERST)

Lies sie aus (mit python3, weil `jq` auf einem durchschnittlichen Linux-Rechner NICHT installiert ist):
```bash
python3 -c "
import json
d=json.load(open('{{INSTALL_DIR}}/store/autonomy-config.json'))
for c in d.get('categories',[]):
    if c.get('key') in ('kanban_archive_done','kanban_stuck_nudge'):
        print(c['key'], c.get('level'))
" 2>/dev/null
```

Die Stufen der beiden Kategorien steuern die Schritte 2 und 4:
- **`kanban_archive_done`** (Schritt 2): level 3 → archiviere selbstständig. level 2 → NICHT archivieren, schlag es auf Telegram vor ("X erledigte Karten, die älter als 7 Tage sind, warten aufs Archivieren, darf ich?") und warte auf die Freigabe. level 1 → melde nur die Anzahl.
- **`kanban_stuck_nudge`** (Schritt 4): level 3 → ping den Zuständigen selbstständig an, und eskaliere an den Inhaber ({{OWNER_NAME}}) NUR nach 2 erfolglosen Audit-Runden (der Kommentarverlauf zeigt, wie oft du angepingt hast). level 2 → nicht selbstständig anpingen, schlag es dem Inhaber ({{OWNER_NAME}}) auf Telegram vor. level 1 → liste nur die festgefahrenen Aufgaben auf.

Fehlt die Config, ist sie unlesbar oder steht der Schlüssel nicht darin (der Befehl oben gibt nichts aus) → level 1: nur melden, nicht archivieren und nicht anpingen. Das ist die Stufe von `seed-config`; eine fehlende Config darf nicht das freizügigste Verhalten einschalten.

## Ablauf

1. **Lies die Zustandsdatei**: `store/kanban-audit-state.json` enthält den Unix-Zeitstempel `last_audit_at`. Beim ersten Lauf ist er null -> niemanden anpingen, nur den Zustand setzen.

   Greif über die Dashboard-API auf das Board zu, NICHT über die `sqlite3`-CLI (siehe Stolperfallen).
   Der Port kommt aus `.env`, so funktioniert es auch auf einem anderen als dem Standardport:
   ```bash
   PORT="$(sed -n 's/^WEB_PORT=//p' {{INSTALL_DIR}}/.env 2>/dev/null | head -1 | tr -d '"')"; PORT="${PORT:-3420}"
   TOKEN="$(cat {{INSTALL_DIR}}/store/.dashboard-token)"
   ```

2. **Aufräumen**: erledigte Karten archivieren, die älter als 7 Tage sind (erst auflisten, dann einzeln archivieren):
   ```bash
   curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:$PORT/api/kanban" | python3 -c "
import json,sys,time
cut=int(time.time())-7*86400
d=[c for c in json.load(sys.stdin) if c.get('status')=='done' and not c.get('archived_at')]
o=[c for c in d if (c.get('updated_at') or 0) < cut]
print(f'Cleanup: examined={len(d)}, hits={len(o)}' + ('' if d else ' (could not measure)'))
for c in o: print(c['id'])
" | tail -n +2 | while read -r id; do
     curl -s -X POST -H "Authorization: Bearer $TOKEN" "http://localhost:$PORT/api/kanban/$id/archive" >/dev/null
   done
   ```

3. **Erkennung festgefahrener Aufgaben** (begonnen und seitdem nicht bewegt, nicht nur `in_progress`; die Logik steckt in `/api/kanban/stuck`):
   ```bash
   curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:$PORT/api/kanban/stuck?planned_days=7&active_days=3" | python3 -c "
import json,sys,time
d=json.load(sys.stdin)
print(f\"Stuck: examined={d['examined']}, hits={len(d['stuck'])}\" + ('' if d['examined'] else ' (could not measure)'))
now=int(time.time())
for c in sorted(d['stuck'], key=lambda c: -c['last_activity']):
    print(' ', c['id'], '|', (c.get('assignee') or '-'), '|', round((now-c['last_activity'])/3600.0,1), 'h |', c['title'])
w=d['waiting']
print(f\"Waiting: {w['examined']}, overdue: {len(w['overdue'])}, without deadline: {w['without_deadline']}\")
for c in w['overdue']:
    print(' ', c['id'], '|', (c.get('assignee') or '-'), '|', c['overdue_days'], 'days late |', c['title'])
"
   ```
   Als Arbeitsspur zählt nur der eigene, nicht automatisierte Kommentar des Zuständigen. Sammel- oder automatisierte Kommentare schreibst du mit `"automated": true` (POST `/api/kanban/<id>/comments`). `waiting` ist kein Stillstand: die überfälligen meldest du dem Inhaber, du pingst sie nicht an.

4. **Festgefahrene Aufgabe -> Ping**: schick für jede festgefahrene Karte eine Agenten-Nachricht an den Zuständigen (außer an {{MAIN_AGENT_ID}}, und nicht, wenn kein Zuständiger eingetragen ist):
   ```
   "Kanban audit: {card_id} ({title}) has been in_progress for {hours_stale}h without movement (since the previous audit). Update the status (done/waiting) or add a comment saying what is blocking it."
   ```


   **AUSFÜHRUNGSHINWEIS zum SQL unten:** die `sqlite3`-CLI ist nicht auf jedem Rechner installiert
   (siehe Stolperfallen), also führe das SQL mit dem eingebauten sqlite3-Modul von python3 aus:
   ```bash
   python3 -c "import sqlite3
for r in sqlite3.connect('{{INSTALL_DIR}}/store/claudeclaw.db').execute('''<SQL GOES HERE>'''):
    print(*r, sep=' | ')"
   ```
   Die Blöcke unten dokumentieren das SQL; die Form `sqlite3 db "..."` in den Beispielen zeigt die LOGIK,
   die tatsächliche Ausführung läuft über den python3-Wrapper oben.

4b. **WAITING-RUNDENPRÜFUNG** (seit 2026-07-27, der vollständige Text steht in der Referenzdatei): `~/.claude/scheduled-tasks/kanban-audit/references/kanban-audit-step4b-waiting.md`.
   **PFLICHTLEKTÜRE beim Ausführen von Schritt 4**: das SQL und die Entscheidungsregeln (ÜBERSCHREITER / NEUZUGANG) stehen dort und dürfen nicht übersprungen werden.

4c. **VERSAND-DETEKTOR FÜR FRISCHE KARTEN (seit 2026-08-24, AUDITKIKULD823: das FEHLTE bis jetzt,
   und ein Kundenbericht lag deshalb 4,5 Stunden herum).** Keines der drei Netze oben (Archivieren erledigter Karten, festgefahrene
   `in_progress`, `waiting` älter als 30 Tage) fängt eine Karte, die HEUTE angelegt wurde, in
   `planned` steht, einen BENANNTEN Zuständigen aus der Flotte hat und ihm NIE geschickt wurde. Der auslösende Fall:
   der Connectors-Bericht 01ABD89F wurde um 15:12 als `planned/samu` angelegt, bis 19:4x ging keine einzige Nachricht
   dazu raus, und der INHABER fragte auf Telegram danach; wir selbst haben es nicht bemerkt.
   ```bash
   LAST="$(python3 -c "
import json
try: print(json.load(open('{{INSTALL_DIR}}/store/kanban-audit-state.json')).get('last_audit_at') or 0)
except Exception: print(0)
")"
   ```
   ```sql
   -- run with the python3-sqlite wrapper; substitute the $LAST value
     SELECT k.id, k.status, k.assignee, datetime(k.created_at,'unixepoch','localtime'), substr(k.title,1,60)
       FROM kanban_cards k
      WHERE k.archived_at IS NULL
        AND k.status IN ('planned','waiting')
        AND k.created_at >= $LAST
        AND lower(k.assignee) IN (<the install's sub-agent names in lowercase, per the agents/ directory>)  -- ALLOWLIST, NOT "NOT IN"
        AND NOT EXISTS (SELECT 1 FROM agent_messages m
                         WHERE m.from_agent <> 'heartbeat'
                           AND (m.content LIKE '%'||k.id||'%'
                                OR (k.id GLOB 'PR[0-9]*' AND m.content LIKE '%#'||substr(k.id,3)||'%'))
                           AND m.created_at >= k.created_at)
      ORDER BY k.created_at
   ```

   **DER `NOT IN`-FILTER REICHT NICHT, ES BRAUCHT EINE ALLOWLIST, UND MEIN EIGENER TEXT SAGTE DAS SCHON, TROTZDEM
   FOLGTE DIE ABFRAGE IHM NICHT (2026-08-26 08:00, gemessen).** Der Absatz unten sagt seit 2026-08-10, dass für einen EXTERNEN
   Autor null Agenten-Nachrichten der ERWARTETE Zustand sind (er bekommt einen PR-Kommentar oder eine E-Mail). Die Abfrage
   hatte jedoch eine Ausschlussliste der Form `NOT IN ('', '<main-agent>', '<owner>')`, also RUTSCHTE jeder externe Name durch. Der Lauf
   auf der Gesamtmenge um 08:00 meldete FÜNF `waiting`-Einträge als nicht verschickt, und ALLE FÜNF gehörten externen Personen
   (zollak, stivi1g-gif, tekt, szuszupaks, zsuzsa). Null echte Befunde, fünf Zeilen Rauschen: genau die Art Rauschen,
   in der ein echter Befund untergehen würde.
   Bericht: examined=N,hits=K,0→notmeasured.
   **DIE ALLGEMEINERE LEHRE: eine Regel, die nur im Text steht, während die ABFRAGE die alte bleibt, ist so viel wert wie eine
   ungeschriebene Regel.** Text und Code müssen GLEICHZEITIG korrigiert werden, sonst widerspricht sich der Skill selbst.
   Gibt es einen Treffer, hat sich die Karte nicht von selbst erledigt: schick sie ihrem Zuständigen und schreib einen
   Kommentar auf die Karte, dass das Audit den Versand nachgeholt hat.
   **NULL TREFFER ALLEIN SIND KEIN BEWEIS: FÜHRE EINE POSITIVKONTROLLE DURCH (2026-08-23 20:2x, gemessen).**
   Das frische Fenster ist typischerweise leer, und die leere Menge sieht genauso aus wie eine Abfrage, die nie anschlägt.
   Lass den Detektor deshalb auch einmal auf der GESAMTEN offenen Menge laufen (ohne die Zeile `created_at >= $LAST`):
   findet er auch dort nichts, ist das INSTRUMENT kaputt, nicht die Welt. Die Abfrage oben, ausgeführt am 2026-08-24
   um 05:5x: frisches Fenster 0 Treffer, Gesamtmenge `planned` 77 + `waiting` 9, der
   Detektor schlägt also an, und die frische Null ist eine ECHTE Null.
   **ABER DER ABGLEICH ÜBER DIE KARTEN-ID ERGIBT BEI JEDER PR-KARTE EINEN FALSCH-POSITIVEN TREFFER (2026-08-24 16:0x, gemessen).**
   Die Abfrage sucht die Karten-ID in den Nachrichten (`content LIKE '%'||k.id||'%'`), aber PR-Karten-IDs
   haben die Form `PR1059`, und im Gespräch nennen wir den PR NIE so, wir nennen ihn
   `#1059`. Deshalb meldete die heutige Runde `PR1058` und `PR1059` als nicht verschickt, obwohl
   ich dem Zuständigen in derselben Stunde zu beiden geschrieben hatte. Der Fehltreffer ist hier teurer als sonst:
   ER VERDECKT DEN ECHTEN BEFUND (an dem Tag eine 30 Tage alte Karte, die wirklich nicht verschickt war, `9D766E19`),
   weil sich die Liste mit Rauschen füllt und ein Mensch eine verrauschte Liste nur überfliegt.
   **KORREKTUR: bei einer PR-Karte auch die Form `#<number>` akzeptieren.**
   ```sql
   AND NOT EXISTS (SELECT 1 FROM agent_messages m
                    WHERE m.from_agent <> 'heartbeat'
                      AND (m.content LIKE '%'||k.id||'%'
                           OR (k.id GLOB 'PR[0-9]*' AND m.content LIKE '%#'||substr(k.id,3)||'%'))
                      AND m.created_at >= k.created_at)
   ```
   `substr(k.id,3)` schneidet das Präfix `PR` ab. Ohne die `GLOB`-Bedingung könnte auch ein Bruchstück einer
   Nicht-PR-Karten-ID zufällig passen.

   **ABER AUCH MEIN EIGENER HEARTBEAT-DIGEST "ERWÄHNT" DIE KARTEN-ID, UND DAS IST EIN FALSCH-POSITIVER TREFFER (2026-08-25, gemessen).**
   Der stündliche Digest listet Karten-IDs auf (die `urgent`-Liste UND die 8 neuesten `waiting`-Karten),
   also findet `content LIKE '%<ID>%'` für jede solche Karte einen Treffer, und der Detektor liest das als Versand.
   DER GEMESSENE FALL: INSTPWURES825 (urgent, Frist morgen) lag drei Stunden unverschickt herum, und seine
   Nachrichtenspur war NICHT null, sondern VIER: alle vier waren mein eigener Digest, der mir die
   Karten-ID vorlas. Die Spur existierte also, sie führte nur nicht zum Zuständigen.
   **KORREKTUR, eine Zeile:** `AND m.from_agent <> 'heartbeat'` innerhalb des NOT EXISTS. Das widerspricht NICHT der
   Regel "jede Nachricht" unten: der Digest ist keine Erwähnung durch einen Menschen oder einen Agenten, sondern ein automatisches
   Vorlesen AN MICH.
   **SEIN WIRKUNGSBEREICH IST SCHMAL, UND AUCH DAS MISS, SETZ ES NICHT VORAUS:** in der Runde 2026-08-25 20:00 lieferten die beiden Varianten
   (mit und ohne heartbeat) DASSELBE Ergebnis, weil der Treffer damals `planned` war und der Digest
   nur die `urgent`-Karten und die neuesten `waiting`-Karten auflistet. Die Blindheit ist also GEZIELT: sie besteht genau für
   die wichtigsten Karten.

   **ZWEI WEITERE LÜCKEN IM SELBEN DETEKTOR (2026-08-25, dieselbe Runde):**
   1. **EIN STATUSWECHSEL WIRFT SIE AUS DEM FENSTER.** Die Abfrage lautet `status IN ('planned','waiting')`. Setzt jemand eine
      unverschickte Karte auf `in_progress`, sucht der Detektor sie NICHT MEHR: es fällt genau die Karte heraus,
      von der das Board behauptet, dass gerade JETZT jemand daran arbeitet. Fehlt die Versandspur,
      ist das Setzen auf `in_progress` selbst das Verdächtige.
   2. **DAS FRISCHE FENSTER GIBT NUR EINE CHANCE.** Der Filter `created_at >= $LAST` ist durch das Backlog-Rauschen begründet
      (auf der alten `planned`-Menge sind null Nachrichten der ERWARTETE Zustand), aber rutscht eine Karte durch eine Runde,
      wird sie nie wieder sichtbar. **Daneben braucht es einen selteneren Lauf auf der GESAMTMENGE** (einmal am Tag,
      z. B. in der Runde um 08:00), und seine Ausgabe darf NICHT die nackte Zahl sein: am 2026-08-25 ergab die Gesamtmenge
      76 `planned` + 5 `waiting` unverschickte Karten, und ein großer Teil der 76 ist legitimer Backlog. Der Befund ist die
      FRISCHE Karte MIT EINEM BENANNTEN ZUSTÄNDIGEN, nicht die Anzahl.

   **DIE BEDINGUNG AKZEPTIERT ABSICHTLICH JEDE Nachricht, die die Karten-ID erwähnt, nicht nur die Richtung
   marveen -> Zuständiger.** Hat der Zuständige sie SELBST angesprochen (seine eigene Karte, Rückmeldung), dann weiß er
   davon, und der Zweck des Versands ist erfüllt. "Korrigiere" das nicht zu einem Filter nur auf ausgehende Nachrichten: dann würde eine Karte,
   die der Zuständige selbst angelegt hat, in jeder Runde einen Fehlalarm auslösen.
   **ABER MELDE DIE 117 NICHT ALS BEFUND: AUFGESCHLÜSSELT SAGT SIE ETWAS ANDERES (dieselbe Messung).** `planned` 110/244,
   `waiting` 7/98. Die alte `planned`-Menge ist BACKLOG: dort sind null Nachrichten der ERWARTETE Zustand, kein Versäumnis.
   Deshalb filtert die Abfrage auf das frische Fenster: der Befund ist die NEUE Karte mit einem benannten Zuständigen, nicht der Backlog.


5. **Aktualisiere die Zustandsdatei** (am ENDE des Laufs): `store/kanban-audit-state.json` -> `{"last_audit_at": <current Unix timestamp>}`.

6. **Nicht delegierte Karten**: jede nicht archivierte, NICHT `done`-Karte (per Ausschluss filtern, nicht durch Aufzählen der Status), deren Zuständiger NULL/leer ist -> protokollieren + Telegram nur, wenn es 3+ davon gibt.
   Bericht: examined=N,hits=K,0→notmeasured.

6a. **Karten mit einem Status, den kein Detektor abdeckt** (KANBANSTATUSZVAK916, PFLICHT in jeder Runde): die anderen
   Detektoren filtern auf die vier Status `planned`, `in_progress`, `waiting`, `done`, aber das Board erlaubt mehr
   (laut dem CHECK im Schema von `kanban_cards` ist auch `testing` gültig). Eine solche Karte taucht in KEINEM
   Detektor auf (gemessener Fall 2026-09-16: `17d07456`, `testing`, seit 2026-09-05); für das Audit existiert sie nicht.
   ```bash
   curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:$PORT/api/kanban" | python3 -c "
import json,sys,time
COVERED={'planned','in_progress','waiting','done'}
for c in json.load(sys.stdin):
    if c.get('archived_at') or c.get('status') in COVERED: continue
    age=(time.time()-(c.get('updated_at') or 0))/86400
    print(c['id'][:8],'|',c.get('status'),'|',round(age,1),'days without movement |',(c.get('title') or '')[:50])
"
   ```
   **Bei einem Treffer:** er kommt mit ID, Status und Alter in den Bericht der Runde, und er
   geht auch auf Telegram raus (Punkt 7), weil die Messungen für festgefahrene und für
   nicht delegierte Karten bei diesen Karten nicht greifen. **Bei 0:** auch im Bericht als 0 aufführen, nicht weglassen,
   sonst ist nicht sichtbar, dass der Schritt gelaufen ist. Erweitere die Menge `COVERED` nur, wenn
   ein Detektor den neuen Status tatsächlich misst, sonst versteckt die Erweiterung die Karte wieder.
   Bericht: examined=N,hits=K,0→notmeasured.

6b. **Detektor für VORDATIERTE ZEITSTEMPEL IM TITEL** (eingeführt am 2026-08-25, weil der Fehler zum vierten Mal passiert ist):
   die in einen Kartentitel geschriebene Uhrzeit kann GESCHÄTZT sein, und in einer langen Session sammelt sie eine MONOTON WACHSENDE Abweichung an
   (gemessener Fall: 17 Karten, von +16 Minuten bis +189 Minuten). Maßgeblich ist `updated_at`, nicht die in den Titel kopierte Uhrzeit:
   das ist eine Denormalisierung, und die Kopie kann abdriften.
   ```bash
   curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:$PORT/api/kanban" | python3 -c "
import json,sys,datetime,re
# IMPORTANT: the pattern must ALSO match the 'HH:1x' form, otherwise you get a silent zero
pat=re.compile(r'(\d{4}-\d{2}-\d{2})\s+(\d{2}):(\d)[\dxX]')
for c in json.load(sys.stdin):
    if c.get('archived_at') or not c.get('updated_at'): continue
    real=datetime.datetime.fromtimestamp(c['updated_at']); m=pat.search(c.get('title') or '')
    if not m or m.group(1)!=real.strftime('%Y-%m-%d'): continue
    d=(real.replace(hour=int(m.group(2)),minute=int(m.group(3))*10,second=0)-real).total_seconds()/60
    if d>10: print(c['id'],'| title claims',m.group(0)[-5:],'| actual',real.strftime('%H:%M'),'| +%d min'%d)
"
   ```
   **Bei einem Treffer:** korrigiere den TITEL auf das tatsächliche `updated_at` (verschiebe `updated_at` NICHT: das ist
   eine Stempelkorrektur, keine Zustandsänderung), und schreib die Anzahl in den Bericht der Runde. Schreib die
   Kommentare NICHT um: der Verlauf muss lesbar bleiben, aber der Titel ist Zustand, und der Heartbeat arbeitet damit.
   **Kontrolle, damit die Null nicht blind ist:** bei 0 Treffern lass es auch auf einem bekannten Positivfall laufen
   (schreib dazu vorübergehend eine Uhrzeit in der Zukunft in den Titel irgendeiner Karte), sonst sieht ein Musterfehler wie null aus.


7. **Schreib auf Telegram nur, wenn** (die ersten beiden Bedingungen werden von ihrem eigenen Block GEZÄHLT, entscheide sie nicht im
   Kopf; beide messen gegen das vorherige `last_audit_at`, also lass sie laufen, BEVOR du in Schritt 5 den Zustand schreibst):
   - **es 3+ festgefahrene Aufgaben gibt, die ZÄHLEN (kritisch).** Nicht jede festgefahrene Karte zählt. Schritt 4 pingt den Hauptagenten
     ({{MAIN_AGENT_ID}}) nie wegen seiner eigenen festgefahrenen Karte an, und eine solche Karte wartet typischerweise auf den Inhaber: würde sie zählen,
     schlüge die Bedingung in jeder Runde auf dieselbe Liste an, und niemand würde den Alarm lesen. Eine festgefahrene Karte kommt
     in die Zählung, wenn sie NICHT dem Hauptagenten gehört, ODER wenn sie erst seit dem vorherigen Audit festgefahren ist (neu). Die alten
     festgefahrenen Karten des Hauptagenten kommen nur in den Bericht; über sie entscheidet der Hauptagent selbst in derselben Runde
     (siehe Stolperfallen).
     ```bash
     curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:$PORT/api/kanban/stuck?planned_days=7&active_days=3" | python3 -c "
import json,sys
PLANNED_DAYS,ACTIVE_DAYS=7,3  # the same two numbers as in the URL (and in step 3)
GRACE=900  # the state is written at the END of the run, the measurement runs earlier: a change in between would never be new
MAIN='{{MAIN_AGENT_ID}}'.strip().lower()
try: last=int(json.load(open('{{INSTALL_DIR}}/store/kanban-audit-state.json')).get('last_audit_at') or 0)
except Exception: last=0
d=json.load(sys.stdin)
counted=[]; own_old=[]
for c in d['stuck']:
    limit=(ACTIVE_DAYS if c['status'] in ('in_progress','testing') else PLANNED_DAYS)*86400
    new=last>0 and c['last_activity']+limit>=last-GRACE  # it was not stuck yet at the previous audit
    own=(c.get('assignee') or '').strip().lower()==MAIN
    (own_old if own and not new else counted).append(c)
print(f\"Stuck alert: examined={d['examined']}, stuck={len(d['stuck'])}, counted={len(counted)}, main agent old={len(own_old)}\" + ('' if d['examined'] else ' (could not measure)') + ('' if last else ' (first run: no previous audit, new cannot be measured)'))
for c in own_old:
    print('  report only:', c['id'], '|', c['status'], '|', c['idle_days'], 'days |', c['title'])
print('OWNER ALERT: yes (3+ counted stuck)' if len(counted)>=3 else 'OWNER ALERT: no')
"
     ```
   - **NEUER Blocker (waiting > 48h).** Entscheidend ist "neu", nicht die 48 Stunden: `waiting`-Karten bleiben lange stehen
     (sie warten auf den Inhaber, auf eine externe Person, auf Hardware), also würde die nackte Bedingung "waiting älter als 48 Stunden"
     in jeder Runde dieselben Karten melden. Es zählt nur eine Karte, die seit dem VORHERIGEN Audit die 48 Stunden ÜBERSCHRITTEN
     hat; so meldet sich jede Karte einmal, und in den anderen Runden kommt nur die Zahl in den Bericht. Miss
     das Alter ab `last_status_at` (wie lange sie schon in dieser Spalte steht), nicht ab `updated_at`: diesen Wert frischt auch ein
     Kommentar auf (siehe Stolperfallen).
     ```bash
     curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:$PORT/api/kanban?status=waiting" | python3 -c "
import json,sys,time
H48=48*3600
GRACE=900  # as above: a crossing between the measurement and the state write must not be lost (rather twice than never)
try: last=int(json.load(open('{{INSTALL_DIR}}/store/kanban-audit-state.json')).get('last_audit_at') or 0)
except Exception: last=0
now=int(time.time())
w=[c for c in json.load(sys.stdin) if c.get('status')=='waiting' and not c.get('archived_at')]
since=lambda c: c.get('last_status_at') or c.get('updated_at') or 0
old=[c for c in w if now-since(c)>H48]
new=[c for c in old if last>0 and since(c)+H48>=last-GRACE]  # it was still within 48 hours at the previous audit
print(f'Waiting > 48h: examined={len(w)}, over 48h={len(old)}, new={len(new)}' + ('' if w else ' (could not measure)') + ('' if last else ' (first run: no previous audit, new cannot be measured)'))
for c in new:
    print(' ', c['id'], '|', (c.get('assignee') or '-'), '|', round((now-since(c))/3600.0,1), 'h |', c['title'])
print('OWNER ALERT: yes (new blocker)' if new else 'OWNER ALERT: no')
"
     ```
   - Karte mit einem Status, den kein Detektor abdeckt (6a): höchstens einmal am Tag zur selben Karte, in den anderen Runden nur im Bericht
   - **EIN HARTER BLOCKER, DER AUF DEN INHABER WARTET, unabhängig von Status und Alter.**
     Die beiden Schwellen oben sind eng, weil beide auf ZUSTAND oder ALTER schauen, aber
     ein Blocker kann frisch sein, und er kann auch `planned` sein. Am 2026-08-11 meldete eine
     Karte, dass das Prepaid-Guthaben eines Anbieters aufgebraucht war und
     jeder Aufruf 429 zurückgab. Sie stand auf `planned` und existierte seit 100 Minuten,
     also griff WEDER "3+ festgefahren" NOCH "waiting > 48h".
     Inzwischen hatte sie vier Arbeitsstränge gestoppt, und nur der Inhaber konnte sie lösen,
     weil es um die Abrechnung ging.
     Die Regel: wenn eine Karte (a) einen harten Stopp beschreibt, (b) ihr Zuständiger der
     Inhaber ist, oder laut ihrer Beschreibung nur der Inhaber es erledigen kann, und (c) es kein
     Zeichen gibt, dass ihm jemand Bescheid gesagt hat, dann geht sie auf Telegram raus.
     Prüfung von (c): schau nach, ob jemand in einer Agenten-Nachricht um Weiterleitung
     gebeten hat, und überflieg deine eigenen ausgehenden Nachrichten. Im Zweifel lieber
     melden: ein zweimal genannter Blocker ist billiger als eine Flotte, die vier Stunden stillsteht.
   - Sonst schweigen (Heartbeat-Stil)

## Stolperfallen

Die ausführliche Liste der Stolperfallen: `~/.claude/scheduled-tasks/kanban-audit/references/kanban-audit-buktatok.md`.

## Überprüfung
- Die Zustandsdatei wurde am Ende des Laufs aktualisiert.
- Die Agenten-Nachrichten waren erfolgreich (200-Antwort).
