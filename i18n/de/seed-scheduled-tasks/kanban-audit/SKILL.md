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

4c. **VERSAND-DETEKTOR FÜR FRISCHE KARTEN (seit 2026-08-24, AUDITKIKULD823: das FEHLTE bis jetzt,
   und ein Kundenbericht lag deshalb 4,5 Stunden herum).** Keines der drei Netze oben (Archivieren erledigter Karten, festgefahrene
   `in_progress`, `waiting` älter als 30 Tage) fängt eine Karte, die HEUTE angelegt wurde, in
   `planned` steht, einen BENANNTEN Zuständigen aus der Flotte hat und ihm NIE geschickt wurde. Der auslösende Fall:
   der Connectors-Bericht 01ABD89F wurde um 15:12 als `planned/samu` angelegt, bis 19:4x ging keine einzige Nachricht
   dazu raus, und der INHABER fragte auf Telegram danach; wir selbst haben es nicht bemerkt.
   Der Detektor (frisches Fenster: `created_at >= LAST`; für die Positivkontrolle mit `KIKULD_TELJES=1` die
   gesamte offene Menge):
   ```bash
KIKULD_TELJES="${KIKULD_TELJES:-0}" python3 -I - <<'PY'
import datetime, json, os, re, subprocess
API = ["bash", "{{INSTALL_DIR}}/scripts/marveen-api.sh"]
def api(*args):
    r = subprocess.run(API + list(args), capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise SystemExit(f"ERROR: {' '.join(args)} -> rc={r.returncode} {r.stderr.strip()[:200]}")
    return json.loads(r.stdout)
MAIN = "{{MAIN_AGENT_ID}}"
FULL = os.environ.get("KIKULD_TELJES") == "1"  # positive control: the whole open set, no LAST filter
try:
    LAST = int(json.load(open("{{INSTALL_DIR}}/store/kanban-audit-state.json")).get("last_audit_at") or 0)
except Exception:
    LAST = 0
# ALLOWLIST, not "NOT IN": the sub-agents of this install, lower case (the main agent is not in agents-list)
subs = {a["name"].lower(): a["name"] for a in api("agents-list") if a.get("name") and a["name"].lower() != MAIN.lower()}
cards = [c for c in api("kanban-list", "--json")
         if not c.get("archived_at") and c.get("status") in ("planned", "waiting")
         and (FULL or int(c["created_at"]) >= LAST)
         and (c.get("assignee") or "").strip().lower() in subs]
CONV = {}  # agent -> {"msgs": [...], "end": bool}: one paged conversation per agent, reused across cards
def conversation(agent, oldest_needed):
    st = CONV.setdefault(agent, {"msgs": [], "end": False})
    # page back with --before until the oldest message is older than the card, or a page comes back empty
    while not st["end"] and (not st["msgs"] or min(int(m["created_at"]) for m in st["msgs"]) >= oldest_needed):
        args = ["messages-list", agent, "--limit", "200"]
        if st["msgs"]:
            args += ["--before", str(min(int(m["id"]) for m in st["msgs"]))]
        page = api(*args)
        if not page:
            st["end"] = True
        st["msgs"].extend(page)
    return st["msgs"]
def needles(cid):
    # the card id anywhere in the text (case-insensitive, like the old SQL LIKE); a PR card (PR<number>)
    # is called #<number> in conversation, so that form counts too. cid[2:] cuts the PR prefix; without
    # the PR[0-9] test a fragment of a non-PR id would match by chance.
    out = [cid.lower()]
    if re.match(r"PR[0-9]", cid):
        out.append("#" + cid[2:].lower())
    return out
def traced(card):
    ns, since = needles(card["id"]), int(card["created_at"])
    for who in {subs[card["assignee"].strip().lower()], MAIN}:
        for m in conversation(who, since):
            if m.get("from_agent") == "heartbeat" or int(m["created_at"]) < since:
                continue  # the heartbeat digest reads ids back to me: not a delivery
            text = (m.get("content") or "").lower()
            if any(n in text for n in ns):
                return True
    return False
hits = [c for c in sorted(cards, key=lambda c: int(c["created_at"])) if not traced(c)]
per = {s: (sum(1 for c in cards if c["status"] == s), sum(1 for c in hits if c["status"] == s)) for s in ("planned", "waiting")}
print(f"Send-out detector ({'full open set' if FULL else 'fresh window'}): examined={len(cards)}, hits={len(hits)}"
      + ("" if cards else " (examined=0: the window is empty, the positive control decides whether the instrument measured)")
      + ("" if LAST or FULL else " (first run: no LAST, the fresh window is the whole set)"))
print("  by status: " + ", ".join(f"{s} {h}/{n}" for s, (n, h) in per.items()))
for c in hits:
    print(" ", c["id"], "|", c["status"], "|", c["assignee"], "|",
          datetime.datetime.fromtimestamp(int(c["created_at"])).strftime("%Y-%m-%d %H:%M"), "|", (c.get("title") or "")[:60])
PY
   ```
   **Die Grenze der Suche, sag sie im Bericht, wenn sie eine Rolle spielt:** sie sucht die Spur im
   Gespräch des Zuständigen UND des Hauptagenten (was sie gesendet oder empfangen haben). Nachrichten zwischen zwei
   ANDEREN Agenten (z. B. ein Sub-Agent schreibt einem anderen zur Karte) sieht sie nicht. Sie irrt
   in Richtung Fehltreffer (sie meldet eine Karte als nicht verschickt), und das ist die sichere Richtung: bevor du
   sendest, prüf den Treffer kurz anhand der Kommentare der Karte (`kanban-comments <id>`).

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
   Kommentar auf die Karte, dass das Audit den Versand nachgeholt hat (`kanban-comment <id> {{MAIN_AGENT_ID}} <file> --automated`).
   **NULL TREFFER ALLEIN SIND KEIN BEWEIS: FÜHRE EINE POSITIVKONTROLLE DURCH (2026-08-23 20:2x, gemessen).**
   Das frische Fenster ist typischerweise leer, und die leere Menge sieht genauso aus wie eine Abfrage, die nie anschlägt.
   Lass den Detektor deshalb auch einmal auf der GESAMTEN offenen Menge laufen (mit `KIKULD_TELJES=1`, ohne den Filter des frischen Fensters):
   findet er auch dort nichts, ist das INSTRUMENT kaputt, nicht die Welt. Der Detektor, ausgeführt am 2026-08-24
   um 05:5x (auf dem alten SQL-Weg): frisches Fenster 0 Treffer, Gesamtmenge `planned` 77 + `waiting` 9, der
   Detektor schlägt also an, und die frische Null ist eine ECHTE Null.
   **ABER DER ABGLEICH ÜBER DIE KARTEN-ID ERGIBT BEI JEDER PR-KARTE EINEN FALSCH-POSITIVEN TREFFER (2026-08-24 16:0x, gemessen).**
   Der Detektor sucht die Karten-ID im Inhalt der Nachrichten, aber PR-Karten-IDs
   haben die Form `PR1059`, und im Gespräch nennen wir den PR NIE so, wir nennen ihn
   `#1059`. Deshalb meldete die heutige Runde `PR1058` und `PR1059` als nicht verschickt, obwohl
   ich dem Zuständigen in derselben Stunde zu beiden geschrieben hatte. Der Fehltreffer ist hier teurer als sonst:
   ER VERDECKT DEN ECHTEN BEFUND (an dem Tag eine 30 Tage alte Karte, die wirklich nicht verschickt war, `9D766E19`),
   weil sich die Liste mit Rauschen füllt und ein Mensch eine verrauschte Liste nur überfliegt.
   **KORREKTUR: bei einer PR-Karte auch die Form `#<number>` akzeptieren.** Das steckt in der Funktion `needles()` des
   Blocks oben, zusammen mit dem Code: `cid[2:]` schneidet das Präfix `PR` ab, und ohne die Bedingung `PR[0-9]` könnte auch ein
   Bruchstück einer Nicht-PR-Karten-ID zufällig passen.

   **ABER AUCH MEIN EIGENER HEARTBEAT-DIGEST "ERWÄHNT" DIE KARTEN-ID, UND DAS IST EIN FALSCH-POSITIVER TREFFER (2026-08-25, gemessen).**
   Der stündliche Digest listet Karten-IDs auf (die `urgent`-Liste UND die 8 neuesten `waiting`-Karten),
   also findet der ID-Abgleich für jede solche Karte einen Treffer, und der Detektor liest das als Versand.
   DER GEMESSENE FALL: INSTPWURES825 (urgent, Frist morgen) lag drei Stunden unverschickt herum, und seine
   Nachrichtenspur war NICHT null, sondern VIER: alle vier waren mein eigener Digest, der mir die
   Karten-ID vorlas. Die Spur existierte also, sie führte nur nicht zum Zuständigen.
   **KORREKTUR, eine Zeile:** die Nachrichten von `heartbeat` im Abgleich überspringen (die Funktion `traced()` des Blocks:
   `from_agent == "heartbeat"` -> `continue`). Das widerspricht NICHT der
   Regel "jede Nachricht" unten: der Digest ist keine Erwähnung durch einen Menschen oder einen Agenten, sondern ein automatisches
   Vorlesen AN MICH.
   **SEIN WIRKUNGSBEREICH IST SCHMAL, UND AUCH DAS MISS, SETZ ES NICHT VORAUS:** in der Runde 2026-08-25 20:00 lieferten die beiden Varianten
   (mit und ohne heartbeat) DASSELBE Ergebnis, weil der Treffer damals `planned` war und der Digest
   nur die `urgent`-Karten und die neuesten `waiting`-Karten auflistet. Die Blindheit ist also GEZIELT: sie besteht genau für
   die wichtigsten Karten.

   **ZWEI WEITERE LÜCKEN IM SELBEN DETEKTOR (2026-08-25, dieselbe Runde):**
   1. **EIN STATUSWECHSEL WIRFT SIE AUS DEM FENSTER.** Der Detektor schaut nur auf `planned`- und `waiting`-Karten. Setzt jemand eine
      unverschickte Karte auf `in_progress`, sucht der Detektor sie NICHT MEHR: es fällt genau die Karte heraus,
      von der das Board behauptet, dass gerade JETZT jemand daran arbeitet. Fehlt die Versandspur,
      ist das Setzen auf `in_progress` selbst das Verdächtige.
   2. **DAS FRISCHE FENSTER GIBT NUR EINE CHANCE.** Der Filter `created_at >= LAST` ist durch das Backlog-Rauschen begründet
      (auf der alten `planned`-Menge sind null Nachrichten der ERWARTETE Zustand), aber rutscht eine Karte durch eine Runde,
      wird sie nie wieder sichtbar. **Daneben braucht es einen selteneren Lauf auf der GESAMTMENGE** (einmal am Tag,
      z. B. in der Runde um 08:00, `KIKULD_TELJES=1`), und seine Ausgabe darf NICHT die nackte Zahl sein: am 2026-08-25 ergab die Gesamtmenge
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

6b. **Detektor für VORDATIERTE ZEITSTEMPEL IM TITEL** (eingeführt am 2026-08-25, weil der Fehler zum vierten Mal passiert ist):
   die in einen Kartentitel geschriebene Uhrzeit kann GESCHÄTZT sein, und in einer langen Session sammelt sie eine MONOTON WACHSENDE Abweichung an
   (gemessener Fall: 17 Karten, von +16 Minuten bis +189 Minuten). Maßgeblich ist `updated_at`, nicht die in den Titel kopierte Uhrzeit:
   das ist eine Denormalisierung, und die Kopie kann abdriften.
   ```bash
python3 -I - <<'PY'
import datetime, json, re, subprocess, time
API = ["bash", "{{INSTALL_DIR}}/scripts/marveen-api.sh"]
def api(*args):
    r = subprocess.run(API + list(args), capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise SystemExit(f"ERROR: {' '.join(args)} -> rc={r.returncode} {r.stderr.strip()[:200]}")
    return json.loads(r.stdout)
# IMPORTANT: the pattern must ALSO match the 'HH:1x' form, otherwise you get a silent zero
pat = re.compile(r'(\d{4}-\d{2}-\d{2})\s+(\d{2}):(\d)[\dxX]')
def drift(c):  # minutes the title claims ahead of updated_at, or None
    if c.get('archived_at') or not c.get('updated_at'):
        return None
    real = datetime.datetime.fromtimestamp(c['updated_at']); m = pat.search(c.get('title') or '')
    if not m or m.group(1) != real.strftime('%Y-%m-%d'):
        return None
    d = (real.replace(hour=int(m.group(2)), minute=int(m.group(3))*10, second=0) - real).total_seconds() / 60
    return (m.group(0)[-5:], real.strftime('%H:%M'), d) if d > 10 else None
# positive control, no card is written: a fixed probe whose title claims 11:2x for an updated_at of 10:00
probe = {'id': 'CONTROL', 'title': '2026-01-15 11:2x control', 'updated_at': int(time.mktime((2026, 1, 15, 10, 0, 0, 0, 0, -1)))}
if not drift(probe):
    raise SystemExit("ERROR: the pattern does not even find the control title, the zero is not measured")
cards = api("kanban-list", "--json")
hits = [(c, drift(c)) for c in cards if drift(c)]
print(f'Title stamp: examined={len(cards)}, hits={len(hits)}, control=ok' + ('' if cards else ' (could not measure)'))
for c, (claim, real, d) in hits:
    print(c['id'], '| title claims', claim, '| actual', real, '| +%d min' % d)
PY
   ```
   **Bei einem Treffer:** die Runde korrigiert ihn NICHT, sie meldet nur: die Anzahl und die Karten-IDs kommen in den
   Bericht, das Korrigieren des Titels ist Handarbeit (darüber entscheidet der Zuständige der Karte oder der Inhaber). Warum: bei jeder echten
   Änderung des Titels setzt das Dashboard auch `updated_at` auf den Zeitpunkt der Änderung (und stempelt die Elternkette
   und den Feldverlauf ebenfalls), "den Titel korrigieren, `updated_at` nicht verschieben" ist über die
   API also nicht möglich: der korrigierte Titel würde im Moment des Schreibens wieder vom aufgefrischten `updated_at` abweichen, und die
   Karte sähe für die altersbasierten Detektoren fälschlich frisch aus. Schreib auch die Kommentare nicht um -- der
   Verlauf muss lesbar bleiben.
   **Kontrolle, damit die Null nicht blind ist:** in jedem Lauf lässt der Block das Muster auch auf einem eingebauten, festen
   Kontrolltitel laufen (er schreibt keine Karte); ist das kein Treffer, hält er mit einer `ERROR:`-Zeile an, und der Schritt ist
   `not measured`.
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
