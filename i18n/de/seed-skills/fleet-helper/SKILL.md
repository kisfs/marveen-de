---
name: fleet-helper
description: Gemeinsame, abhängigkeitsfreie Python-Helfer für die Agenten-Flotte: Dashboard-API (Erinnerungen, Nachrichten, Kanban), Telegram-MarkdownV2-Escaping und regelbasierte Mail.app-Sortierung. Nutze sie, um deterministische Arbeit (Abrufen/Filtern/SQL/Formatieren/Escapen) in Python zu erledigen, statt Modell-Tokens dafür im LLM-Turn zu verbrennen. Das Dashboard-Token wird beim Aufruf aus store/.dashboard-token gelesen, nie fest eingetragen.
---

# fleet-helper

Verlagere deterministische Arbeit (Abrufen / Filtern / SQL / Formatieren / Escapen) aus dem Modell
in Python, damit Heartbeats und geplante Aufgaben nicht mehr in jedem Zyklus Tokens dafür ausgeben,
dieselbe Infrastruktur neu herzuleiten. Nur Python-3-Standardbibliothek, keine pip-Abhängigkeiten.

Es sind keine Geheimnisse oder personenbezogenen Daten eingebaut: Das Dashboard-Token wird beim Aufruf aus
`store/.dashboard-token` gelesen, das Projektverzeichnis kommt aus `CLAW_DIR`
(oder wird automatisch erkannt), und persönliche Absender-/Stichwortlisten liegen in einer per gitignore ausgeschlossenen
`mail_rules.json` (siehe `scripts/mail_rules.example.json`).

## Wann verwenden
- Erinnerungen speichern/suchen, Tagesprotokoll schreiben, Agenten-Nachrichten senden.
- Kanban lesen (heute fällig / hängt fest / nach Status), ohne SQL von Hand zu schreiben.
- Einen Kanban-Kommentar, eine Verschiebung oder ein Feld schreiben, wo `scripts/kartya-es-ertesites.py`
  deinen Agenten ablehnt (seine Liste ist fest eingetragen; siehe unten "Kanban-Schreibzugriffe").
- Text für eine Telegram-MarkdownV2-Nachricht escapen.
- Ein E-Mail-Heartbeat: ungelesene Mails zu einem kompakten JSON vorfiltern, bevor das Modell
  darüber nachdenkt.
- Ein tokensparendes Heartbeat-Gate bauen (siehe unten "Das Heartbeat-Gate-Muster").

## Skripte
- `scripts/fleet.py` - Dashboard-API + Kanban-Lesehelfer + MarkdownV2-Escaper
  (CLI und importierbares Modul).
  - **Es gibt ZWEI Escaper, und die falsche Wahl hebelt die Formatierung aus (Messung vom 2026-08-28).**
    `mdv2` escapet ALLES, auch das `*`: aus deinen `*felkover*`-Markern wird `\*felkover\*`,
    also einfacher Text. Das ist richtig, wenn du die Nachricht PER PROGRAMM zusammensetzt
    (du escapest den dynamischen Teil und setzt danach selbst das `*` darum). Für eine HÄNDISCH GESCHRIEBENE
    lange Nachricht (Morgen-Briefing) brauchst du `mdv2b`: Es lässt das `*` stehen, escapet alles andere
    UND führt vor dem Senden `outgoing_gate_check` aus (Em Dash,
    ` -- `, ungerade Anzahl Sternchen). Findet es etwas, endet es mit Exit 2 und gibt NICHTS aus.
- `scripts/mail_triage.py` - regelbasierter Filter für ungelesene Mail.app-Mails (macOS), JSON-Ausgabe,
  sendet nie und markiert nie als gelesen.
- `scripts/gate_example.py` - Referenz-Heartbeat-Gate; sein Shell-Aufruf IST
  der verpflichtende Keep-alive-Tool-Aufruf (der LLM-Turn wird nicht übersprungen, nur billig gemacht).
- `scripts/mail_rules.example.json` - kopiere sie nach `mail_rules.json` (per gitignore ausgeschlossen) und
  trag deine echten Absender/Stichwörter ein.
- `scripts/README.md` - vollständige Nutzung und die Beschreibung des Heartbeat-Gate-Musters.

## Schnellstart
🛑 **NUTZE EINEN `../../`-RELATIVEN PFAD, KEINEN NACKTEN RELATIVEN PFAD -- das
CWD deiner Shell ist dein eigenes Agentenverzeichnis (`<project-root>/agents/<name>/`), NICHT das
Repo-Wurzelverzeichnis, daher führt ein nackter relativer Pfad unten dort ins Leere.** Das
CWD eines Sub-Agenten liegt immer genau zwei Ebenen unter dem Projektverzeichnis
(`agentDir()` in `src/web/agent-config.ts`: `PROJECT_ROOT/agents/<name>`), daher
erreicht `../../` das Wurzelverzeichnis von JEDEM Agenten aus, auf JEDER Maschine -- kein fest eingetragener
absoluter Pfad nötig. (`$CLAUDE_PROJECT_DIR`, das anderswo für
Hook-`command`-Felder genutzt wird, hilft hier NICHT: In einem normalen Bash-Aufruf eines Agenten ist es nicht
gesetzt, gemessen: leer.) (Zweimal in einer Nacht passiert, 2026-08-17: Zwei Agenten der Flotte
führten jeweils ein `find / -iname fleet.py` ab der Wurzel aus, um dieses
Skript zu finden -- eine Suche in macOS-/iCloud-Ordnern, die über 10 Minuten außer Kontrolle lief.)
```bash
P=../../seed-skills/fleet-helper/scripts
python3 $P/fleet.py mdv2 "Tomorrow (8:00) - report!"   # escaped MarkdownV2 (kills *bold*)
cat brief.txt | python3 $P/fleet.py mdv2b            # keeps *bold*, refuses em dash / " -- "
python3 $P/fleet.py kanban-due
python3 $P/mail_triage.py 90                            # unread <= 90 min -> JSON
```

## Kanban-Schreibzugriffe (comment / move / set)
`scripts/kartya-es-ertesites.py` ist der abgesicherte Weg für einen Kartenkommentar oder eine
Statusverschiebung (Akzent-Gate, Benachrichtigung des Kartenverantwortlichen, die Automatik-Markierung), und WO ES LÄUFT, BLEIBT
ES DER WEG. Seine Liste ist allerdings fest eingetragen, daher wird auf einer Installation, deren Agenten
nicht darin stehen, jeder `--author` abgelehnt. Die drei folgenden Befehle haben keine Liste: Sie senden, was
das Dashboard annimmt, und sie prüfen nichts von dem, was das abgesicherte Werkzeug prüft.
```bash
P=../../seed-skills/fleet-helper/scripts
python3 $P/fleet.py kanban-comment <id> <author> "<text>"       # or "-": the text from stdin
python3 $P/fleet.py kanban-move <id> <status> <actor>           # actor REQUIRED
python3 $P/fleet.py kanban-set <id> <field> <value> <actor>     # "null" clears; actor REQUIRED
```
- **Der Actor ist keine Dekoration.** Die Move-Route nutzt ihn, um das
  "Aufgabe dir zugewiesen"-Echo zu unterdrücken, wenn du deine eigene Karte verschiebst; ohne ihn antwortet die Verschiebung
  trotzdem mit `{"ok":true}`, und das Echo kommt später an und kostet eine Runde. Die
  PUT-Route schreibt ihn in das Audit-Ereignis der Statusänderung. Ein fehlendes Argument ist ein
  Aufruffehler (Exit 2), und es wird nichts gesendet.
- `kanban-set` schreibt EIN Feld pro Aufruf: title, description, status, assignee,
  priority, project, parent_id, due_date, sort_order, archived_at. Jedes andere Feld
  ergibt einen 400er, der die akzeptierten Felder nennt, und die Karte wird nicht angefasst. Es ist der einzige
  mitgelieferte Weg, due_date, project, parent_id und sort_order zu setzen.
- Eine Verschiebung oder ein Set hier hinterlässt KEINEN Kommentar. Wo der Grund wichtig ist, schreibe
  zuerst den Kommentar.
- Der Body wird mit `json.dumps` aus den Argumenten gebaut, daher sind Backticks und `$(...)`
  in einem Kommentar Text, nie Shell.

## Das Heartbeat-Gate-Muster (die wertvolle Idee)
Häufige Heartbeats wecken das Modell oft nur, um deterministische Prüfungen auszuführen, und
bleiben dann still: verschwendete Tokens. Den Turn einfach zu überspringen kann unsicher sein, wenn dein
Kanal-Transport (z. B. ein Telegram-MCP über eine stdio-Pipe) einen regelmäßigen
lokalen Tool-Aufruf braucht, um verbunden zu bleiben. Das sichere Muster: Behalte den Turn, aber mach ihn
billig - die erste Aktion des Heartbeats führt ein `gate.py` über die Shell aus (dieser eine
Bash-Aufruf IST das Keep-alive), das Gate erledigt die deterministischen Prüfungen und gibt ein
`has_signal`-Flag aus; bei `false` schreibt das Modell eine Zeile und hört auf, bei `true`
übernimmt es nur die Beurteilung + Benachrichtigung. Scheduler und Runner bleiben unverändert. Die
vollständige Begründung und zwei hart erkämpfte Lektionen zur Zeitplanung stehen in `scripts/README.md`
(Cron-Kollisionen mit anderen Heartbeats vermeiden; Abwägung bei `skipIfBusy`).

## Sicherheit
- Das Token wird beim Aufruf aus `store/.dashboard-token` gelesen und nie ausgegeben oder committet.
- Die Kanban-LESE-Helfer (due / stuck / status) sind reines Lese-SQL. Die drei
  SCHREIB-Befehle gehen mit dem Token über die Dashboard-API, wie jeder andere
  Schreibzugriff hier; bevorzuge `scripts/kartya-es-ertesites.py`, wenn dein Agent auf dessen
  Liste steht.
- `mail_rules.json` (deine echten Absender) ist per gitignore ausgeschlossen.
