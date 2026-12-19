# Kanban-Audit: 4b. Altersprüfung für waiting (Referenzen)

4b. **ALTERSPRÜFUNG FÜR WAITING (seit 2026-07-27, das FEHLTE bis jetzt im Ablauf)**: bis jetzt schaute das Audit
   NUR auf festgefahrene `in_progress`-Karten, nie auf `waiting`. Deshalb lagen 12 Karten
   30+ Tage unbemerkt herum, darunter ein Sicherheitsfix (34 Tage) und eine Antwort, die wir einer externen
   Person schuldeten (sie wartete seit 5 Tagen auf Freigabe).
   ```sql
   SELECT id, assignee, date(updated_at,'unixepoch','localtime'), substr(title,1,60)
     FROM kanban_cards
    WHERE archived_at IS NULL AND status='waiting'
      AND updated_at < strftime('%s','now','-30 days')
    ORDER BY updated_at
   ```
   (Führe es mit dem python3-sqlite-Wrapper oben aus.)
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
     **DIE RICHTIGE ÜBERSCHREITER-ABFRAGE, zum Kopieren:**
     ```sql
     -- the ones that crossed the 30 day line SINCE THE PREVIOUS AUDIT
     SELECT id, assignee, datetime(updated_at,'unixepoch','localtime'), substr(title,1,45)
       FROM kanban_cards
      WHERE archived_at IS NULL AND status='waiting'
        AND updated_at <  strftime('%s','now','-30 days')   -- already 30+ days old TODAY
        AND updated_at >= <LAST> - 30*86400;                -- was NOT yet at the PREVIOUS audit
     ```
     Am 2026-08-19 ergab das zwei Karten (E728AE14, E3702858, beide 2026-07-20 11:25) -- das
     Instrument schlägt also an, wenn es etwas zu finden gibt.
     **UND IN DER PRAXIS IST ZWEIG (a) EINE FAST LEERE MENGE:** damit eine Karte seit dem vorherigen Audit IN `waiting`
     KOMMT UND sofort 30+ Tage alt ist, dürfte der Statuswechsel `updated_at` NICHT auffrischen.
     Hier frischt er es auf. Such (a) also nicht mit einem Detektor, sondern im Moment
     des Statuswechsels -- der eigentliche Gegenstand des Berichts sind die ÜBERSCHREITER-Liste und die hervorgehobenen Fälle (externe Person/Sicherheit).
   - Das Ausdünnen des Backlogs ist eine ENTSCHEIDUNG DES INHABERS, mach es nicht selbstständig (siehe die Stolperfalle zum Deep-Clean).
     Deine Aufgabe ist es, die Liste zu erstellen. Bericht: examined=N,hits=K,0→notmeasured.
