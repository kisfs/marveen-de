---
name: kanban-audit
description: Kanban-Board-Audit alle 4 Stunden. Aufräumen (erledigte Karten, die älter als 7 Tage sind, archivieren) + Nachverfolgung festgefahrener Aufgaben (begonnen, seitdem nicht bewegt -> den Zuständigen anpingen).
---

# Kanban-Audit alle 4 Stunden

## Wann es läuft
- 8:00, 12:00, 16:00, 20:00 (kanban-audit cron 0 8,12,16,20)

## Autonomiestufe (über die Config gesteuert, PFLICHT, ZUERST)

Lies sie mit `grep` aus, in einem EIGENEN Bash-Aufruf (das db-write-gate verweigert einen Befehl, der den Pfad der Datei an python3 übergibt,
und `jq` ist auf einem durchschnittlichen Linux-Rechner nicht installiert); die Zeile `"level"` unter dem Schlüssel ist die Stufe:
```bash
grep -A4 -E '"(kanban_archive_done|kanban_stuck_nudge)"' "{{INSTALL_DIR}}/store/autonomy-config.json"
```

Die Stufen der beiden Kategorien steuern die Schritte 2 und 4:
- **`kanban_archive_done`** (Schritt 2): level 3 → archiviere selbstständig. level 2 → NICHT archivieren, schlag es auf Telegram vor ("X erledigte Karten, die älter als 7 Tage sind, warten aufs Archivieren, darf ich?") und warte auf die Freigabe. level 1 → melde nur die Anzahl.
- **`kanban_stuck_nudge`** (Schritt 4): level 3 → ping den Zuständigen selbstständig an, und eskaliere an den Inhaber ({{OWNER_NAME}}) NUR nach 2 erfolglosen Audit-Runden (der Kommentarverlauf zeigt, wie oft du angepingt hast). level 2 → nicht selbstständig anpingen, schlag es dem Inhaber ({{OWNER_NAME}}) auf Telegram vor. level 1 → liste nur die festgefahrenen Aufgaben auf.

Fehlt die Config, ist sie unlesbar oder steht der Schlüssel nicht darin (der Befehl oben gibt nichts aus) → level 1: nur melden, nicht archivieren und nicht anpingen. Das ist die Stufe von `seed-config`; eine fehlende Config darf nicht das freizügigste Verhalten einschalten.

## Datenzugriff: die Dashboard-API, über den Helfer (KEIN `sqlite3`, KEIN Token auf der Kommandozeile)

Öffne die Datenbank (`store/claudeclaw.db`) NICHT direkt, weder mit dem Befehl `sqlite3` noch mit dem
python-Modul `sqlite3`: der Befehl `sqlite3` ist nicht auf jedem Rechner installiert, und das Governance-Gate
verbietet dem Agenten ebenfalls den direkten Datenbankzugriff. Die Abfragen und Schreibvorgänge JEDES Schritts (auch die der Stolperfallen) laufen
über den Helfer `bash {{INSTALL_DIR}}/scripts/marveen-api.sh <verb>`; der Helfer ermittelt den Token und
den Port selbst, der Token kommt nie auf die Kommandozeile. Die Blöcke unten laufen unter `python3 -I -` und
rufen den Helfer auf.
Der Exit-Code des Helfers: 0 in Ordnung, 1 der Server hat einen Fehler geliefert, 2 falscher Aufruf, 3 das Dashboard hat nicht geantwortet.
Die Blöcke halten beim ersten Code ungleich 0 mit einer `ERROR: ...`-Zeile an: der Schritt ist dann NICHT gemessen,
und der Bericht sagt `not measured`, nicht null.

Die Verben, die diese Runde verwendet:
- `kanban-list --json`: die nicht archivierten Karten, mit allen Feldern (`created_at`, `updated_at`,
  `last_status_at` in Sekunden); er hat keinen Statusfilter, die Blöcke filtern selbst;
- `kanban-stuck --planned-days 7 --active-days 3 --json`: die rohe Antwort des Detektors für festgefahrene Karten
  (`examined`, `stuck[]`, `waiting{examined, overdue[], without_deadline}`);
- `kanban-archive <card-id> --actor {{MAIN_AGENT_ID}}`: eine Karte archivieren (`--actor` benennt, wer archiviert hat);
- `kanban-comment <card-id> {{MAIN_AGENT_ID}} <file> --automated`: ein automatisierter Kommentar (der Text AUS
  EINER DATEI, vorher mit dem Write-Tool dorthin geschrieben); wegen `--automated` zählt der Detektor für festgefahrene Karten ihn nie
  als Arbeit;
- `kanban-comments <card-id> --json`: die Kommentare einer Karte als JSON-Liste, in aufsteigender `created_at`-Reihenfolge
  (eine unbekannte Karte ist ein Fehler, keine leere Liste); ohne `--json` gibt er Zeilen zum Lesen aus (`#id Autor
  Zeit`, dann der ganze Text), mach darauf kein `json.loads`;
- `messages-list <agent> --limit 200 [--before <message-id>]`: das Gespräch des Agenten (was er gesendet ODER
  empfangen hat), das Neueste zuerst, höchstens 200 pro Aufruf; mit `--before` bekommst du die ältere Seite;
- `agents-list`: die Sub-Agenten (Feld `name`); der Hauptagent (`{{MAIN_AGENT_ID}}`) steht NICHT darin;
- `message {{MAIN_AGENT_ID}} <recipient> <file>`: eine Agenten-Nachricht (der Text AUS EINER DATEI); nur die
  Ausgabe `OK id=<n>` heißt, dass sie rausgegangen ist.

## Ablauf

1. **Lies die Zustandsdatei**: `store/kanban-audit-state.json` enthält den Unix-Zeitstempel `last_audit_at`. Beim ersten Lauf ist er null -> niemanden anpingen, nur den Zustand setzen.

   Greif über den Helfer auf das Board zu (siehe Datenzugriff oben), NICHT über die `sqlite3`-CLI und NICHT über einen
   eigenen Token-Aufruf (siehe Stolperfallen). Eine gesonderte Vorbereitung (Port, Token) ist nicht nötig: der Helfer kümmert sich darum.

2. **Aufräumen**: erledigte Karten archivieren, die älter als 7 Tage sind (erst auflisten, dann einzeln archivieren). Der
   Block listet standardmäßig NUR auf; er archiviert nur mit `ARCHIVAL=1`, und das gibst du nur bei level 3 an (level 2
   und 1: die Liste und die Anzahl kommen in den Vorschlag oder in den Bericht):
   ```bash
ARCHIVAL="${ARCHIVAL:-0}" python3 -I - <<'PY'
import json, os, subprocess, time
API = ["bash", "{{INSTALL_DIR}}/scripts/marveen-api.sh"]
def api(*args, parse=True):
    r = subprocess.run(API + list(args), capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise SystemExit(f"ERROR: {' '.join(args)} -> rc={r.returncode} {r.stderr.strip()[:200]}")
    return json.loads(r.stdout) if parse else r.stdout
cut = int(time.time()) - 7*86400
d = [c for c in api("kanban-list", "--json") if c.get('status') == 'done' and not c.get('archived_at')]
o = [c for c in d if (c.get('updated_at') or 0) < cut]
print(f'Cleanup: examined={len(d)}, hits={len(o)}' + ('' if d else ' (could not measure)'))
for c in o:
    print(' ', c['id'])
if os.environ.get("ARCHIVAL") == "1":
    n = 0
    for c in o:
        api("kanban-archive", c['id'], "--actor", "{{MAIN_AGENT_ID}}", parse=False)
        n += 1
    print(f'Archived: {n}/{len(o)}')
PY
   ```
   Kommt beim Archivieren eine `ERROR:`-Zeile, sind die Karten davor schon archiviert, die fehlgeschlagene und
   die danach nicht: der Bericht bekommt die ID der fehlgeschlagenen Karte und die `ERROR:`-Zeile.

3. **Erkennung festgefahrener Aufgaben** (begonnen und seitdem nicht bewegt, nicht nur `in_progress`; die Logik steckt in `/api/kanban/stuck`, das Verb `kanban-stuck` ruft sie auf):
   ```bash
python3 -I - <<'PY'
import json, subprocess, time
API = ["bash", "{{INSTALL_DIR}}/scripts/marveen-api.sh"]
def api(*args):
    r = subprocess.run(API + list(args), capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise SystemExit(f"ERROR: {' '.join(args)} -> rc={r.returncode} {r.stderr.strip()[:200]}")
    return json.loads(r.stdout)
d = api("kanban-stuck", "--planned-days", "7", "--active-days", "3", "--json")
print(f"Stuck: examined={d['examined']}, hits={len(d['stuck'])}" + ('' if d['examined'] else ' (could not measure)'))
now = int(time.time())
for c in sorted(d['stuck'], key=lambda c: -c['last_activity']):
    print(' ', c['id'], '|', (c.get('assignee') or '-'), '|', round((now - c['last_activity']) / 3600.0, 1), 'h |', c['title'])
w = d['waiting']
print(f"Waiting: {w['examined']}, overdue: {len(w['overdue'])}, without deadline: {w['without_deadline']}")
for c in w['overdue']:
    print(' ', c['id'], '|', (c.get('assignee') or '-'), '|', c['overdue_days'], 'days late |', c['title'])
PY
   ```
   Als Arbeitsspur zählt nur der eigene, nicht automatisierte Kommentar des Zuständigen. Sammel- oder automatisierte Kommentare schreibst du mit dem Schalter `--automated`: `bash {{INSTALL_DIR}}/scripts/marveen-api.sh kanban-comment <id> {{MAIN_AGENT_ID}} <file> --automated` (der Body bekommt `"automated": true`; schreib den Text vorher mit dem Write-Tool in die Datei). Auch ein automatisierter Kommentar frischt `updated_at` auf (siehe Stolperfallen), das Flag betrifft nur den Detektor für festgefahrene Karten. `waiting` ist kein Stillstand: die überfälligen meldest du dem Inhaber, du pingst sie nicht an.

4. **Festgefahrene Aufgabe -> Ping**: schick für jede festgefahrene Karte eine Agenten-Nachricht an den Zuständigen (außer an {{MAIN_AGENT_ID}}, und nicht, wenn kein Zuständiger eingetragen ist):
   ```
   "Kanban audit: {card_id} ({title}) has been in_progress for {hours_stale}h without movement (since the previous audit). Update the status (done/waiting) or add a comment saying what is blocking it."
   ```
   Schreib den Text der Nachricht mit dem Write-Tool in die Datei `{{INSTALL_DIR}}/api-uzenet.txt` und schick sie ab:
   `bash {{INSTALL_DIR}}/scripts/marveen-api.sh message {{MAIN_AGENT_ID}} <assignee> {{INSTALL_DIR}}/api-uzenet.txt`.
   Nur die Ausgabe `OK id=<n>` heißt, dass sie rausgegangen ist. Eine Datei, ein Senden: schreiben, senden, und erst dann die nächste.

4b. **WAITING-RUNDENPRÜFUNG** (seit 2026-07-27, der vollständige Text steht in der Referenzdatei): `~/.claude/scheduled-tasks/kanban-audit/references/kanban-audit-step4b-waiting.md`.
   **PFLICHTLEKTÜRE beim Ausführen von Schritt 4**: die Abfrage und die Entscheidungsregeln (ÜBERSCHREITER / NEUZUGANG) stehen dort und dürfen nicht übersprungen werden.
   Fehlt diese Datei, überspring den Schritt und nenne den Schritt und die Datei im Bericht; ergänze ihn nicht aus dem Gedächtnis.

4c. **VERSAND-DETEKTOR FÜR FRISCHE KARTEN** (AUDITKIKULD823; die Abfrage und die Fälle stehen in der Referenzdatei): `~/.claude/scheduled-tasks/kanban-audit/references/kanban-audit-step4c-kikuldes.md`.
   **PFLICHTLEKTÜRE, und in jeder Runde auszuführen**: er fängt die Karte, die HEUTE angelegt wurde, einen benannten
   Zuständigen aus der Flotte hat und ihm nie geschickt wurde. Die anderen drei Netze sehen sie nicht.
   Fehlt diese Datei, überspring den Schritt und nenne den Schritt und die Datei im Bericht; ergänze ihn nicht aus dem Gedächtnis. Ihre Regeln:
   - Null Treffer allein sind kein Beweis: lass ihn einmal am Tag (in der Runde um 08:00) auch mit `KIKULD_TELJES=1` laufen, auf der
     gesamten offenen Menge. Findet er auch dort nichts, ist das Instrument kaputt.
   - Bei einem Treffer prüf zuerst die Kommentare der Karte (`kanban-comments <id>`), dann schick sie ihrem Zuständigen und schreib einen
     automatischen Kommentar auf die Karte, dass das Audit den Versand nachgeholt hat.
   - Der Befund ist die frische Karte mit einem benannten Zuständigen, nicht die Anzahl: auf der alten `planned`-Menge sind null Nachrichten der erwartete Zustand.
   Bericht: examined=N,hits=K,0→notmeasured.

5. **Aktualisiere die Zustandsdatei** (am ENDE des Laufs): `store/kanban-audit-state.json` -> `{"last_audit_at": <current Unix timestamp>}`.

6. **Nicht delegierte Karten**: jede nicht archivierte, NICHT `done`-Karte (per Ausschluss filtern, nicht durch Aufzählen der Status), deren Zuständiger NULL/leer ist -> protokollieren + Telegram nur, wenn es 3+ davon gibt.
   Bericht: examined=N,hits=K,0→notmeasured.

6a. **Karten mit einem Status, den kein Detektor abdeckt** (KANBANSTATUSZVAK916, PFLICHT in jeder Runde): die anderen
   Detektoren filtern auf die vier Status `planned`, `in_progress`, `waiting`, `done`, aber das Board erlaubt mehr
   (laut dem CHECK im Schema von `kanban_cards` ist auch `testing` gültig). Eine solche Karte taucht in KEINEM
   Detektor auf (gemessener Fall 2026-09-16: `17d07456`, `testing`, seit 2026-09-05); für das Audit existiert sie nicht.
   ```bash
python3 -I - <<'PY'
import json, subprocess, time
API = ["bash", "{{INSTALL_DIR}}/scripts/marveen-api.sh"]
def api(*args):
    r = subprocess.run(API + list(args), capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise SystemExit(f"ERROR: {' '.join(args)} -> rc={r.returncode} {r.stderr.strip()[:200]}")
    return json.loads(r.stdout)
COVERED = {'planned', 'in_progress', 'waiting', 'done'}
cards = [c for c in api("kanban-list", "--json") if not c.get('archived_at')]
hits = [c for c in cards if c.get('status') not in COVERED]
print(f'Uncovered status: examined={len(cards)}, hits={len(hits)}' + ('' if cards else ' (could not measure)'))
for c in hits:
    age = (time.time() - (c.get('updated_at') or 0)) / 86400
    print(c['id'][:8], '|', c.get('status'), '|', round(age, 1), 'days without movement |', (c.get('title') or '')[:50])
PY
   ```
   **Bei einem Treffer:** er kommt mit ID, Status und Alter in den Bericht der Runde, und er
   geht auch auf Telegram raus (Punkt 7), weil die Messungen für festgefahrene und für
   nicht delegierte Karten bei diesen Karten nicht greifen. **Bei 0:** auch im Bericht als 0 aufführen, nicht weglassen,
   sonst ist nicht sichtbar, dass der Schritt gelaufen ist. Erweitere die Menge `COVERED` nur, wenn
   ein Detektor den neuen Status tatsächlich misst, sonst versteckt die Erweiterung die Karte wieder.
   Bericht: examined=N,hits=K,0→notmeasured.

6b. **Detektor für VORDATIERTE ZEITSTEMPEL IM TITEL** (die Abfrage und die Erklärung stehen in der Referenzdatei): `~/.claude/scheduled-tasks/kanban-audit/references/kanban-audit-step6b-cimbelyeg.md`.
   **PFLICHTLEKTÜRE, und in jeder Runde auszuführen**: er sucht eine Karte, deren Titel eine spätere Uhrzeit nennt als das
   `updated_at` der Karte. Bei einem Treffer korrigiert die Runde NICHTS, sie meldet nur (die Anzahl und die Karten-IDs); schreib weder den
   Titel noch die Kommentare um. Schlägt die eingebaute Kontrolle nicht an, hält der Block mit einer `ERROR:`-Zeile an, und der Schritt ist `not measured`.
   Fehlt diese Datei, überspring den Schritt und nenne den Schritt und die Datei im Bericht; ergänze ihn nicht aus dem Gedächtnis.
   Bericht: examined=N,hits=K,0→notmeasured.

7. **Schreib auf Telegram nur, wenn** (die ersten beiden Bedingungen werden von ihrem eigenen Block GEZÄHLT, entscheide sie nicht im
   Kopf; beide messen gegen das vorherige `last_audit_at`, also lass sie laufen, BEVOR du in Schritt 5 den Zustand schreibst):
   - **es 3+ festgefahrene Aufgaben gibt, die ZÄHLEN (kritisch).** Nicht jede festgefahrene Karte zählt. Schritt 4 pingt den Hauptagenten
     ({{MAIN_AGENT_ID}}) nie wegen seiner eigenen festgefahrenen Karte an, und eine solche Karte wartet typischerweise auf den Inhaber: würde sie zählen,
     schlüge die Bedingung in jeder Runde auf dieselbe Liste an, und niemand würde den Alarm lesen. Eine festgefahrene Karte kommt
     in die Zählung, wenn sie NICHT dem Hauptagenten gehört, ODER wenn sie erst seit dem vorherigen Audit festgefahren ist (neu). Die alten
     festgefahrenen Karten des Hauptagenten kommen nur in den Bericht; über sie entscheidet der Hauptagent selbst in derselben Runde
     (siehe Stolperfallen).
     ```bash
python3 -I - <<'PY'
import json, subprocess
API = ["bash", "{{INSTALL_DIR}}/scripts/marveen-api.sh"]
def api(*args):
    r = subprocess.run(API + list(args), capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise SystemExit(f"ERROR: {' '.join(args)} -> rc={r.returncode} {r.stderr.strip()[:200]}")
    return json.loads(r.stdout)
PLANNED_DAYS,ACTIVE_DAYS=7,3  # the same two numbers as in the call (and in step 3)
GRACE=900  # the state is written at the END of the run, the measurement runs earlier: a change in between would never be new
MAIN='{{MAIN_AGENT_ID}}'.strip().lower()
try: last=int(json.load(open('{{INSTALL_DIR}}/store/kanban-audit-state.json')).get('last_audit_at') or 0)
except Exception: last=0
d=api("kanban-stuck", "--planned-days", "7", "--active-days", "3", "--json")
counted=[]; own_old=[]
for c in d['stuck']:
    limit=(ACTIVE_DAYS if c['status'] in ('in_progress','testing') else PLANNED_DAYS)*86400
    new=last>0 and c['last_activity']+limit>=last-GRACE  # it was not stuck yet at the previous audit
    own=(c.get('assignee') or '').strip().lower()==MAIN
    (own_old if own and not new else counted).append(c)
print(f"Stuck alert: examined={d['examined']}, stuck={len(d['stuck'])}, counted={len(counted)}, main agent old={len(own_old)}" + ('' if d['examined'] else ' (could not measure)') + ('' if last else ' (first run: no previous audit, new cannot be measured)'))
for c in own_old:
    print('  report only:', c['id'], '|', c['status'], '|', c['idle_days'], 'days |', c['title'])
print('OWNER ALERT: yes (3+ counted stuck)' if len(counted)>=3 else 'OWNER ALERT: no')
PY
     ```
   - **NEUER Blocker (waiting > 48h).** Entscheidend ist "neu", nicht die 48 Stunden: `waiting`-Karten bleiben lange stehen
     (sie warten auf den Inhaber, auf eine externe Person, auf Hardware), also würde die nackte Bedingung "waiting älter als 48 Stunden"
     in jeder Runde dieselben Karten melden. Es zählt nur eine Karte, die seit dem VORHERIGEN Audit die 48 Stunden ÜBERSCHRITTEN
     hat; so meldet sich jede Karte einmal, und in den anderen Runden kommt nur die Zahl in den Bericht. Miss
     das Alter ab `last_status_at` (wie lange sie schon in dieser Spalte steht), nicht ab `updated_at`: diesen Wert frischt auch ein
     Kommentar auf (siehe Stolperfallen).
     ```bash
python3 -I - <<'PY'
import json, subprocess, time
API = ["bash", "{{INSTALL_DIR}}/scripts/marveen-api.sh"]
def api(*args):
    r = subprocess.run(API + list(args), capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise SystemExit(f"ERROR: {' '.join(args)} -> rc={r.returncode} {r.stderr.strip()[:200]}")
    return json.loads(r.stdout)
H48=48*3600
GRACE=900  # as above: a crossing between the measurement and the state write must not be lost (rather twice than never)
try: last=int(json.load(open('{{INSTALL_DIR}}/store/kanban-audit-state.json')).get('last_audit_at') or 0)
except Exception: last=0
now=int(time.time())
w=[c for c in api("kanban-list", "--json") if c.get('status')=='waiting' and not c.get('archived_at')]
since=lambda c: c.get('last_status_at') or c.get('updated_at') or 0
old=[c for c in w if now-since(c)>H48]
new=[c for c in old if last>0 and since(c)+H48>=last-GRACE]  # it was still within 48 hours at the previous audit
print(f'Waiting > 48h: examined={len(w)}, over 48h={len(old)}, new={len(new)}' + ('' if w else ' (could not measure)') + ('' if last else ' (first run: no previous audit, new cannot be measured)'))
for c in new:
    print(' ', c['id'], '|', (c.get('assignee') or '-'), '|', round((now-since(c))/3600.0,1), 'h |', c['title'])
print('OWNER ALERT: yes (new blocker)' if new else 'OWNER ALERT: no')
PY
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
     gebeten hat, und überflieg deine eigenen ausgehenden Nachrichten
     (`bash {{INSTALL_DIR}}/scripts/marveen-api.sh messages-list {{MAIN_AGENT_ID}} --limit 200`, für ältere
     `--before <the oldest id of the page>`). Im Zweifel lieber
     melden: ein zweimal genannter Blocker ist billiger als eine Flotte, die vier Stunden stillsteht.
   - Sonst schweigen (Heartbeat-Stil)

## Stolperfallen

Die ausführliche Liste der Stolperfallen: `~/.claude/scheduled-tasks/kanban-audit/references/kanban-audit-buktatok.md`.

## Überprüfung
- Die Zustandsdatei wurde am Ende des Laufs aktualisiert.
- Die Agenten-Nachrichten waren erfolgreich (`OK id=<n>` in der Ausgabe).
