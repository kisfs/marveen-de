# Dream Engine: Bereich 2, Gedächtnis-Gesundheit (Referenzen)

## Inhalt
- Vektorisierung: die fehlenden Vektoren füllen (Backfill)
- Veraltete Stufe heiß und exakte Duplikate: die nur lesende Abfrage
- Wodurch eine Zeile als veraltet gilt
- Die Pflichtprüfung vor dem Massen-Verschieben
- Vorgänge und der Befehl zum Verschieben
- Der Beweis für den Erfolg: das Zurücklesen

```bash
# Vectorization: the backfill embeds the memories that have no vector yet (with Ollama), and says how many it found.
# attempted = this many memories had no vector; embedded = this many were filled now; failed = this many were not.
# Exit code 1 (the server answered 502): there was something to fill and none of it worked, i.e. the embedding
# backend is down. That is an error, not "nothing to do": into Errors.
bash {{INSTALL_DIR}}/scripts/marveen-api.sh memory-backfill
```

Veraltete Stufe heiß (heiße Erinnerungen, die zuletzt vor mehr als 7 Tagen geschrieben wurden) und exakte Duplikate, pro Agent:
```bash
python3 -I - <<'PY'
import json, subprocess, time
from collections import defaultdict
API = ["bash", "{{INSTALL_DIR}}/scripts/marveen-api.sh"]
def api(*args):
    r = subprocess.run(API + list(args), capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise SystemExit(f"ERROR: {' '.join(args)} -> rc={r.returncode} {r.stderr.strip()[:200]}")
    return json.loads(r.stdout)
agents = ["{{MAIN_AGENT_ID}}"] + [a["name"] for a in api("agents-list") if a.get("name") != "{{MAIN_AGENT_ID}}"]
cut = int(time.time()) - 604800  # seven days, in seconds
def last_write(m):
    # the AGE decides, not how often it is read: updated_at, or created_at when updated_at is empty
    return int(m.get("updated_at") or m["created_at"])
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
stale, newest = [], 0
for ag in agents:
    hot, hot_moved, hot_capped = listing(ag, "hot")
    warm, warm_moved, warm_capped = listing(ag, "warm")
    for tier, rows, moved, capped in (("hot", hot, hot_moved, hot_capped), ("warm", warm, warm_moved, warm_capped)):
        if moved:
            print(f"WARNING: {ag}/{tier}: the list moved while paging, a row may have been skipped")
        if capped:
            print(f"WARNING: {ag}/{tier}: hit 100 pages, {len(rows)} rows read, the list is cut")
    for m in hot:
        if last_write(m) < cut:
            stale.append(m)
            newest = max(newest, last_write(m))
    seen = defaultdict(list)
    for m in hot + warm:
        seen[m["content"].strip()].append(m)
    for same in seen.values():
        if len(same) > 1:
            keep = max(same, key=last_write)
            print("DUPLICATE", ag, "| kept:", keep["id"], "| to cold:", ",".join(str(m["id"]) for m in same if m is not keep))
print("STALE hot:", len(stale), "| newest last write:",
      time.strftime("%Y-%m-%d %H:%M", time.localtime(newest)) if newest else "-")
for m in sorted(stale, key=last_write):
    print(m["id"], "|", m["agent_id"], "|", time.strftime("%Y-%m-%d", time.localtime(last_write(m))), "|",
          m["content"][:120].replace("\n", " "))
PY
```
Der Filter ist der Zeitpunkt des letzten Schreibvorgangs (`updated_at`, oder `created_at`, wenn dieses leer ist), nicht wie oft eine
Zeile gelesen wird (DREAMHOTKOR916): `accessed_at` wird von der Gedächtnissuche und vom Heartbeat bei jedem
Lesen aktualisiert, häufig gelesene Zeilen würden also nie altern (2026-09-16: 38 von 57 heißen Zeilen waren so). So
fällt auch eine alte Zeile, die heute neu geschrieben wurde, nicht heraus.

Der Block oben liest nur: Er liest jede Seite jedes Agenten und gibt erst dann die Kandidaten aus. Das
Verschieben kommt NACH dem Lauf des Blocks, anhand der ausgegebenen ID-Liste: Ein eigenes Verschieben würde die Zeilen auf den
noch nicht gelesenen Seiten verschieben, und eine Zeile würde übersprungen.

**PFLICHT VOR DEM MASSEN-VERSCHIEBEN:** Sieh dir die ANZAHL und das Datum des neuesten Treffers an. Ist das
heute, ist der Filter falsch: Hör auf. Das Verschieben muss auf GENAU der ausgegebenen ID-Liste laufen, wiederhole den Filter nicht
(am 2026-07-30 und 31 verschob ein falscher Filter Zeilen vom selben Tag in die Stufe kalt, und ohne ID-Liste ließen sie sich nur
anhand einer Inhaltsstichprobe wiederherstellen).

Vorgänge:
1. Nicht vektorisierte Erinnerungen: Melde, wie viele das Backfill gefunden und gefüllt hat.
2. Veraltete Einträge der Stufe heiß → in die Stufe KALT. Nie löschen.
3. Exakt doppelter Inhalt: Melde ihn und verschiebe die älteren Kopien in die Stufe kalt.

Das Verschieben läuft Erinnerung für Erinnerung über das Hilfsprogramm (nur die Kategorie ändert sich; Inhalt und Inhaber bleiben):
```bash
bash {{INSTALL_DIR}}/scripts/marveen-api.sh memory-move <ID> cold {{MAIN_AGENT_ID}}
```
Bei der Erinnerung eines Sub-Agenten kann die Antwort eine Warnung `owner_mismatch` enthalten: Das ist erwartet, die Zeile gehört nicht
dem Hauptagenten, und das Verschieben hat trotzdem stattgefunden.

**DER BEWEIS FÜR DEN ERFOLG IST DAS ZURÜCKLESEN, nicht der Exit-Code (2026-08-07, gemessen auf dem alten SQL-Weg:
`changes()` zeigte 0 für 14 erfolgreiche Verschiebungen).** Nach dem Verschieben: `memory-get <ID>` für jede verschobene ID
(`category` = `cold`), und die Abfrage oben erneut ausführen (die verschobenen IDs erscheinen darin nicht mehr). Das falsche
Instrument lügt stillschweigend, auch in die pessimistische Richtung: Führe das Verschieben nicht noch einmal aus, nur weil eine
Zahl 0 zeigte.
