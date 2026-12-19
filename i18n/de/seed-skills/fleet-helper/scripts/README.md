# fleet-helper

Gemeinsame, abhängigkeitsfreie Python-Helfer für eine Agenten-Flotte im Stil von ClaudeClaw. Das
Ziel: deterministische Arbeit (Abrufen / Filtern / SQL / Formatieren / Escapen) in Python erledigen,
statt Modell-Tokens dafür im LLM-Turn zu verbrennen.
Nur Python-3-Standardbibliothek.

Es sind keine Geheimnisse oder personenbezogenen Daten eingebaut: Das Dashboard-Token wird beim Aufruf aus
`store/.dashboard-token` gelesen, Pfade kommen aus `CLAW_DIR` (oder werden
automatisch erkannt), und persönliche Absender-/Stichwortlisten liegen in einer per gitignore ausgeschlossenen
`mail_rules.json` (siehe `mail_rules.example.json`).

## fleet.py - Dashboard-API + Kanban + MarkdownV2
CLI (weniger Tokens als ein curl-Block) oder als Modul importieren:

```bash
python3 fleet.py mdv2 "Tomorrow (8:00) - report!"   # escaped MarkdownV2
python3 fleet.py mem-save  <agent> "text" warm "k1, k2"
python3 fleet.py mem-search <agent> "query" warm
python3 fleet.py msg <from> <to> "message"
python3 fleet.py agents
python3 fleet.py kanban-due | kanban-stuck <sec> | kanban-status <status>
python3 fleet.py kanban-comment <id> <author> <text|->   # writes; see SKILL.md "Kanban writes"
python3 fleet.py kanban-move <id> <status> <actor>
python3 fleet.py kanban-set <id> <field> <value> <actor>
```

MarkdownV2: `escape_mdv2()` escapet wörtlichen Text. Escape zuerst den dynamischen Text,
dann setze deine eigenen `*...*`-Fettmarker um die escapten Stücke.

## mail_triage.py - regelbasierter Filter für ungelesene Mails (macOS Mail.app)
Ohne Zugangsdaten (osascript), gibt JSON zurück, sendet nie und markiert nie als gelesen. Kategorien:
`important` / `review` / `dropped`. Echte Absender/Stichwörter gehören in `mail_rules.json`.

## Das Heartbeat-Gate-Muster (der interessante Teil)

Häufige Agenten-"Heartbeats" (regelmäßige Prüfungen alle N Minuten) wecken das LLM oft
nur, um deterministische Prüfungen auszuführen (Mails lesen, eine DB abfragen, einen Kalender durchsehen), und
entscheiden dann, dass es nichts zu melden gibt. Das sind größtenteils verschwendete Tokens.

Die naive Lösung, "den LLM-Turn überspringen, wenn sich nichts geändert hat", kann unsicher sein: Wenn dein
Kanal-Transport (z. B. ein Telegram-MCP-Server über eine stdio-Pipe) darauf angewiesen ist, dass der
Agent regelmäßig einen lokalen Tool-Aufruf macht, um verbunden zu bleiben, wird die Pipe beim kompletten Überspringen
des Turns untätig, und die Verbindung bricht ab (eingehende Nachrichten gehen verloren).

Das Muster, das die Einsparung OHNE dieses Risiko bringt:

1. Behalte den Heartbeat-Turn, aber mach ihn billig. Die verpflichtende erste
   Aktion des Heartbeats ist, ein einzelnes `gate.py` über die Shell auszuführen. **Dieser eine Bash-Aufruf IST der
   lokale Keep-alive-Tool-Aufruf** - der Transport bleibt aktiv.
2. `gate.py` erledigt alle deterministischen Prüfungen (Mailfilter, Kanban-SQL,
   Kalenderdurchsicht) außerhalb des Modells und gibt ein kompaktes JSON mit einem `has_signal`-Flag aus.
3. Wenn `has_signal == false`: Das Modell schreibt eine kurze Zeile und hört auf. Keine
   externe Nachricht, und vor allem kein AppleScript / SQL / Filtern im Modell.
4. Wenn `has_signal == true`: Das Modell übernimmt nur die Beurteilung (lohnt es sich,
   das zu melden? wie formulieren?) und sendet die Benachrichtigung.

Die Token-Einsparung kommt nicht vom Überspringen des Turns (der Keep-alive-Aufruf war
ohnehin verpflichtend), sondern davon, dass "das LLM arbeitet sich in jedem Zyklus durch
AppleScript+SQL+Filtern" ersetzt wird durch "das LLM führt ein Gate aus + liest ein winziges
JSON". Am Kern von Scheduler und Runner muss nichts geändert werden: Es braucht nur einen
umformulierten Heartbeat-Prompt und das Gate-Skript.

Stolperfallen bei der Zeitplanung (in einem Live-Test schmerzhaft gelernt):

1. **Vermeide Cron-Kollisionen mit anderen Heartbeats.** Wenn zwei Heartbeats in derselben
   Minute in derselben Session landen, verliert einer immer (er wird vom Turn des anderen
   geschluckt), und sein Zyklus fällt stillschweigend jedes Mal aus. Eine `*/30`-Aufgabe (:00,:30)
   kollidiert immer mit einer `*/15`-Aufgabe (:00,:15,:30,:45). Plane einen Heartbeat mit Gate NICHT
   auf :00/:15/:30/:45 (oder eine Minute, die ein anderer Heartbeat nutzt) - wähle
   versetzte Minuten, z. B. `7,23,37,53 * * * *`. Das war der eigentliche Grund, warum unsere
   ersten drei Live-Zyklen nie ausgelöst wurden - nicht `skipIfBusy`.
2. **`skipIfBusy`:** Ein Heartbeat mit Gate braucht trotzdem seinen Turn, damit das
   Keep-alive ausgelöst wird. Mit `skipIfBusy:true` kann eine beschäftigte Session den Zyklus
   komplett verwerfen. Wo das Keep-alive wichtig ist, bevorzuge `skipIfBusy:false` (den
   Prompt einreihen); die Arbeit pro Zyklus ist absichtlich billig, daher schadet das Einreihen nicht.

`gate_example.py` ist ein Referenz-Gate (Mail + Kanban + Kalender), das du anpassen kannst.

## Aufbau
```
fleet.py                 # shared lib + CLI
mail_triage.py           # unread-mail filter
gate_example.py          # reference heartbeat gate (keep-alive == the gate call)
mail_rules.example.json  # copy to mail_rules.json (gitignored) with real values
```

## Sicherheitshinweise
- Das Token wird beim Aufruf aus `store/.dashboard-token` gelesen. Gib es nie aus und committe es nie.
- Die Kanban-Lesehelfer sind reines Lese-SQL; die drei Schreibbefehle (kanban-comment / kanban-move / kanban-set) gehen über die Dashboard-API, siehe SKILL.md "Kanban-Schreibzugriffe" (Actor bei move und set erforderlich).
- `mail_rules.json` (deine echten Absender) muss per gitignore ausgeschlossen sein (siehe `.gitignore`).

## Lizenz
MIT, wie das übergeordnete Projekt (ClaudeClaw / marveen).
