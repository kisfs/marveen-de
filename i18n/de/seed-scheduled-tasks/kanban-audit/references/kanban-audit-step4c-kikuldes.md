# Kanban-Audit: 4c. Versand-Detektor (Referenzen)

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
