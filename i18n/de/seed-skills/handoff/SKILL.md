---
name: handoff
description: Erstellt ein HANDOFF.md-Dokument, das den Kontext an die nächste Session übergibt. Verwende ihn, wenn du die Session wechselst, die Arbeit an einen anderen Agenten übergibst oder den Kontext einer komplexen Aufgabe vor dem Zurücksetzen des Kontextfensters bewahren musst. Wird ausgelöst durch den Befehl "/handoff" oder das Präfix "handoff:" in Agenten-Nachrichten.
---

# Handoff -- Übergabe des Session-Kontexts

## Wann verwenden

- Du stößt bald an die Kontextgrenze und musst den Stand der Aufgabe bewahren
- Eine Aufgabe muss in einer frischen Session weitergehen (deiner oder der eines anderen Agenten)
- Delegation einer komplexen, mehrstufigen Aufgabe an einen anderen Agenten
- Der Inhaber sagt ausdrücklich `/handoff` oder bittet darum, "save context for later"
- Vor einem `/checkpoint`, wenn die Aufgabe zu komplex für 3-5 Stichpunkte ist

## Argumente

| Argument | Pflicht | Beschreibung |
|----------|----------|-------------|
| `purpose` | JA | Was die nächste Session mit diesem Kontext tun soll |
| `target` | nein | Agentenname (z. B. `target=dev2`) -- sendet per Agenten-Nachricht, statt eine Datei zu schreiben |
| `output` | nein | Abweichender Dateipfad (Standard: `HANDOFF.md` in der Projektwurzel) |

Beispiele:
- `/handoff purpose="Continue the Pipedrive connector PR review and address CI failures"`
- `/handoff purpose="Finish the scheduler forceSend implementation" target=dev2`
- `/handoff purpose="Debug the auth redirect loop" output=/tmp/handoff-auth.md`

## Vorgehen

### 1. Kontext sammeln

Sammle Daten aus diesen Quellen (überspringe jede, die nichts liefert):

```bash
# Active kanban cards (assigned to current agent or recently touched).
# Via the dashboard API, NOT the sqlite3 CLI: sqlite3 (and jq) are absent on a
# stock Linux install -- measured on two live hosts 2026-08-04, where the CLI
# call died with exit 127 while python3 was present on both.
AGENT_ID="$(echo $BOT_NAME | tr '[:upper:]' '[:lower:]')"
PORT="$(sed -n 's/^WEB_PORT=//p' .env 2>/dev/null | head -1 | tr -d '"')"; PORT="${PORT:-3420}"
curl -s -H "Authorization: Bearer $(cat store/.dashboard-token)" \
  "http://localhost:$PORT/api/kanban" | AGENT_ID="$AGENT_ID" python3 -c "
import json,os,sys
me=os.environ.get('AGENT_ID','')
rows=[c for c in json.load(sys.stdin)
      if not c.get('archived_at') and ((c.get('assignee') or '').lower()==me or c.get('status')=='in_progress')]
rank={'urgent':0,'high':1,'normal':2,'low':3}
rows.sort(key=lambda c:(rank.get(c.get('priority'),9), -(c.get('updated_at') or 0)))
for c in rows[:10]:
    print(c['id'], '|', c.get('status'), '|', c.get('priority'), '|', (c.get('assignee') or '-'), '|', c.get('title'))
"

# Hot memories from last 24h
curl -s -H "Authorization: Bearer $(cat store/.dashboard-token)" \
  "http://localhost:$PORT/api/memories?agent=$AGENT_ID&category=hot&limit=10"

# Recent warm memories (project context)
curl -s -H "Authorization: Bearer $(cat store/.dashboard-token)" \
  "http://localhost:$PORT/api/memories?agent=$AGENT_ID&category=warm&limit=5"

# Today's daily log
DATE=$(date +%Y-%m-%d)
curl -s -H "Authorization: Bearer $(cat store/.dashboard-token)" \
  "http://localhost:$PORT/api/daily-log?agent=$AGENT_ID&date=$DATE"
```

Nimm außerdem aus deinem aktuellen Gesprächskontext auf:
- Die letzten wichtigen Nachrichten vom Inhaber/von anderen Agenten und die Entscheidungen
- Fehlermuster oder Erkenntnisse aus dem Debugging
- Dateipfade und Zeilennummern, an denen du gearbeitet hast
- Git-Branch, nicht committete Änderungen, offene PRs

### 2. HANDOFF.md erzeugen

Gliedere sie in genau diese 5 Abschnitte:

```markdown
# Handoff: {purpose}

Generated: {ISO timestamp}
From: {agent name}
To: {target agent or "next session"}

## Goal
{What the overall task is trying to accomplish. 2-3 sentences max.}

## Current Progress
{What has been done so far. Bullet list with specifics:
- File paths changed
- PRs opened (with URLs)
- Kanban card IDs and their status
- Key decisions made}

## What Worked
{Approaches, tools, or patterns that succeeded:
- Specific commands or API calls that gave good results
- Architecture decisions that held up
- Workarounds that solved blockers}

## What Didn't Work
{Dead ends, failed approaches, gotchas:
- Commands or approaches that failed and WHY
- Assumptions that turned out wrong
- Edge cases discovered}

## Next Steps
{Concrete, actionable items for the receiving session, each with its kanban card ID or the marker `KÁRTYA NÉLKÜL` (no card):
1. First thing to do (most specific) -- card #123
2. Second thing -- KÁRTYA NÉLKÜL
3. ...
Keep each step concrete enough to execute without asking questions.}
```

### 3. Ausliefern

**Dateimodus** (Standard): Schreibe HANDOFF.md in die Projektwurzel (oder an den `output`-Pfad).

**Agenten-Nachrichten-Modus** (`target=` angegeben): Sende den vollständigen Inhalt von HANDOFF.md als Agenten-Nachricht:

```bash
curl -s -X POST http://localhost:$PORT/api/messages \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $(cat store/.dashboard-token)" \
  -d "{\"from\":\"$AGENT_ID\",\"to\":\"TARGET\",\"content\":\"[HANDOFF] purpose: ... \n\n$(cat HANDOFF.md)\"}"
```

### 4. Bestätigen

Melde dem Inhaber/Aufrufer:
- Wohin die Übergabe geschrieben wurde (Dateipfad oder ID der Agenten-Nachricht)
- Zusammenfassung: wie viele Kanban-Karten, Erinnerungen und Protokolleinträge aufgenommen wurden
- Die `purpose`-Zeile zum schnellen Nachschlagen

## Stolperfallen

- Nimm KEINE Geheimnisse, Tokens oder .env-Werte in die Übergabe auf
- Nimm KEINE vollständigen Dateiinhalte auf -- verwende Pfade und Zeilennummern
- Größenbudget: Ziel 4000 Zeichen, harte Grenze bei 8000. Die Übergabe bleibt in JEDER Runde im Kontext der nächsten Session
  und wird bei jedem Neustart durch den context-guard neu geschrieben, ihre Größe zahlst du also doppelt (gemessen am 2026-11-24 an einer
  Flotte mit 7 Agenten: Übergaben von 3,4k-15,8k Bytes, 8-33 Neustarts pro Agent in 36 h). Gib den Stand weiter, nicht die Vorgeschichte: Abgeschlossene
  Arbeit kommt mit einer Zeile ins Tagesprotokoll, nicht hierher; nenne Karten-, Kommentar- und Nachrichten-IDs, statt ihren
  Inhalt zu wiederholen; liste nur die erledigten Punkte auf, die die nächste Session sonst noch einmal machen könnte.
- Wenn der `target=`-Agent nicht läuft (tmux prüfen), warne und weiche auf den Dateimodus aus
- Die Übergabe ist eine Momentaufnahme -- sie veraltet. Platziere den Zeitstempel gut sichtbar

## Verhältnis zu anderen Persistenzmechanismen

| Mechanismus | Umfang | Die Übergabe nutzt ihn als |
|-----------|-------|--------------------|
| checkpoint | Session-Zusammenfassung (SQLite) | Quelle: holt aktuelle Checkpoint-Daten |
| DREAM.md | Nächtliche Konsolidierung | Nicht direkt -- zu allgemein |
| heißes Gedächtnis | Stand der aktiven Aufgabe | Quelle: nimmt aktive heiße Erinnerungen auf |
| warmes Gedächtnis | Stabiler Projektkontext | Quelle: nimmt relevanten warmen Kontext auf |
| Kanban | Aufgabenverfolgung | Quelle: nimmt zugewiesene/aktive Karten auf |
| Tagesprotokoll | Chronologische Aufzeichnung | Quelle: nimmt die heutigen Protokolleinträge auf |

Die Übergabe LIEST aus diesen Systemen, ERSETZT sie aber nicht. Nach einer Übergabe soll die empfangende Session trotzdem den Live-Stand von Kanban/Gedächtnis prüfen -- die Übergabe beschleunigt den Start mit Kontext, sie ist nicht die maßgebliche Quelle. Aber auch das Kanban ist nicht die vollständige To-do-Liste: Jeder offene Punkt unter Next Steps in der Übergabe ist neben den Kanban-Karten eine eigene Aufgabe, auch wenn er mit `KÁRTYA NÉLKÜL` markiert ist. In ihrer ersten Runde legt die empfangende Session für jeden solchen Punkt eine Karte an oder schreibt daneben, warum keine nötig ist.
