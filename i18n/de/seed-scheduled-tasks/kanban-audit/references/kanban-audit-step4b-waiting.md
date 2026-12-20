# Kanban-Audit: 4b. Altersprüfung für waiting (Referenzen)

4b. **ALTERSPRÜFUNG FÜR WAITING (seit 2026-07-27, das FEHLTE bis jetzt im Ablauf)**: bis jetzt schaute das Audit
   NUR auf festgefahrene `in_progress`-Karten, nie auf `waiting`. Deshalb lagen 12 Karten
   30+ Tage unbemerkt herum, darunter ein Sicherheitsfix (34 Tage) und eine Antwort, die wir einer externen
   Person schuldeten (die Antwort wartete seit 5 Tagen auf Freigabe).
   Die Abfrage läuft über die Dashboard-API (`kanban-list --json`, in python gefiltert; öffne die DB nicht
   direkt, siehe den Abschnitt Datenzugriff in der SKILL.md). Ein Lauf liefert die vollständige Liste der 30+ Tage alten Karten UND
   die Markierung ÜBERSCHREITER (die ÜBERSCHREITER-Regel steht unten, bei der Lehre vom 2026-08-19):
   ```bash
python3 -I - <<'PY'
import datetime, json, subprocess, time
API = ["bash", "{{INSTALL_DIR}}/scripts/marveen-api.sh"]
def api(*args):
    r = subprocess.run(API + list(args), capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise SystemExit(f"ERROR: {' '.join(args)} -> rc={r.returncode} {r.stderr.strip()[:200]}")
    return json.loads(r.stdout)
D30 = 2592000  # 30 days, in seconds
try:
    LAST = int(json.load(open("{{INSTALL_DIR}}/store/kanban-audit-state.json")).get("last_audit_at") or 0)
except Exception:
    LAST = 0
now = int(time.time())
waiting = [c for c in api("kanban-list", "--json") if not c.get("archived_at") and c.get("status") == "waiting"]
old = sorted((c for c in waiting if int(c.get("updated_at") or 0) < now - D30), key=lambda c: int(c.get("updated_at") or 0))
# CROSSER (atlepo): 30+ days old TODAY, but at the PREVIOUS audit it was not yet (updated_at >= LAST - 30 days)
atlepo = [c for c in old if LAST and int(c.get("updated_at") or 0) >= LAST - D30]
print(f"Waiting 30+ days: examined={len(waiting)}, hits={len(old)}, of them CROSSER={len(atlepo)}"
      + ("" if waiting else " (could not measure)")
      + ("" if LAST else " (first run: no LAST, CROSSER can not be measured)"))
for c in old:
    print(" ", "CROSSER" if c in atlepo else "       ", c["id"], "|", c.get("assignee") or "-", "|",
          datetime.datetime.fromtimestamp(int(c.get("updated_at") or 0)).strftime("%Y-%m-%d %H:%M"), "|",
          (c.get("title") or "")[:60])
PY
   ```
   - Melde dem Inhaber NICHT in jeder Runde die nackte Zahl (das würde auch zu Rauschen werden). Melde dich, wenn
     die Zahl seit dem vorherigen Audit WÄCHST, oder wenn eine darunter ist, die eine EXTERNE
     Person oder die Sicherheit betrifft.
   - **ABER WACHSTUM KANN ZWEI VERSCHIEDENE URSACHEN HABEN, UND NUR EINE DAVON IST EIN BEFUND (2026-08-08, gemessen).**
     Das Audit um 16:00 maß, dass die Zahl von 3 auf 4 gewachsen war -- und die vierte war KEIN neues Problem:
     `cbe2a240` (Überarbeitung des Update-Systems) überschritt AN DEM TAG die 30 Tage, mit unverändertem Inhalt.
     Meldest du schon, sobald die nackte Zahl wächst, schlägst du jedes Mal Alarm, wenn eine alte
     Karte einfach altert -- das Signal hängt dann vom Kalender ab, nicht von der Wirklichkeit.
     **VORGEHEN: teil es vor dem Melden in ZWEI Teile auf.** (a) NEUZUGANG: sie ist seit dem vorherigen Audit IN
     `waiting` GEKOMMEN und ist schon 30+ Tage alt -- selten, und ein echter Befund. (b) ÜBERSCHREITER: sie stand schon auf `waiting`,
     sie hat erst jetzt die 30 Tage erreicht -- das ist das Werk des Kalenders, keine Veränderung. Melde NUR zu (a)
     und zu den hervorgehobenen Fällen (externe Person/Sicherheit); (b) kommt ins Transkript und gehört in die
     nächste Prioritätsabwägung. Zur Unterscheidung genügt eine Abfrage: ist das `updated_at` der Karte
     ÄLTER als das vorherige `last_audit_at`, ist sie ein ÜBERSCHREITER.

     **ABER DER SATZ OBEN LEGT EINE ABFRAGE NAHE, DIE NIE ANSCHLAGEN KANN -- MIR IST DAS PASSIERT
     (2026-08-19 11:5x, eigener Fehler, während der Runde bemerkt).** Ich las den Text so, dass ein NEUZUGANG
     eine Karte ist, deren `updated_at` NACH dem vorherigen Audit liegt, und schrieb: `updated_at >= LAST AND
     updated_at < now-30 days`. **Diese beiden Bedingungen sind NIE gleichzeitig wahr:** was vor vier Stunden aufgefrischt wurde,
     kann nicht seit 30 Tagen herumliegen. Die Abfrage liefert also IMMER null, und die Null sieht aus wie ein
     beruhigendes Messergebnis. Genau die Art von Metrik, die von keiner Wirklichkeit widerlegt werden kann
     (siehe [[feedback_a_metric_needs_a_refuter]]).
     **DIE RICHTIGE ÜBERSCHREITER-BEDINGUNG** steckt im Block oben (`atlepo`), zusammen mit dem Code: HEUTE schon
     30+ Tage alt (`updated_at < now - 30 days`) UND beim VORHERIGEN Audit noch NICHT
     (`updated_at >= LAST - 30 days`). Auf dem alten SQL-Weg gemessen ergab das am 2026-08-19 zwei Karten (E728AE14, E3702858, beide 2026-07-20 11:25) -- das
     Instrument schlägt also an, wenn es etwas zu finden gibt.
     **UND IN DER PRAXIS IST ZWEIG (a) EINE FAST LEERE MENGE:** damit eine Karte seit dem vorherigen Audit IN `waiting`
     KOMMT UND sofort 30+ Tage alt ist, dürfte der Statuswechsel `updated_at` NICHT auffrischen.
     Hier frischt er es auf. Such (a) also nicht mit einem Detektor, sondern im Moment
     des Statuswechsels -- der eigentliche Gegenstand des Berichts sind die ÜBERSCHREITER-Liste und die hervorgehobenen Fälle (externe Person/Sicherheit).
   - Das Ausdünnen des Backlogs ist eine ENTSCHEIDUNG DES INHABERS, mach es nicht selbstständig (siehe die Stolperfalle zum Deep-Clean).
     Deine Aufgabe ist es, die Liste zu erstellen. Bericht: examined=N,hits=K,0→notmeasured.
