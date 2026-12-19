---
name: retrospective
description: Analysiere die aktuelle Session auf Verbesserungsmöglichkeiten bei Skills, Gedächtnis und Arbeitsablauf. Startet einen Sub-Agenten für eine unvoreingenommene Analyse. Nutze ihn, wenn eine Session komplexe Problemlösung, Fehlerbehebung, Korrekturen durch den Inhaber oder mehrstufige Arbeitsabläufe enthielt. Wird mit dem Befehl "/retrospective" oder am Ende einer Session nach umfangreicher Arbeit aufgerufen.
---

# Retrospektive -- Session-Analyse & Verbesserung

## Wann verwenden

- Nach einer komplexen Session (5+ Tool-Aufrufe, Fehlerbehebung, mehrstufiger Arbeitsablauf)
- Wenn der Inhaber deine Vorgehensweise korrigiert hat ("nein, mach es so")
- Nach einem gescheiterten Versuch, der eine andere Strategie erfordert hat
- Bevor das Kontextfenster einer produktiven Session erschöpft ist
- Ausdrücklich über den Befehl `/retrospective`

## Argumente

| Argument | Pflicht | Beschreibung |
|----------|----------|-------------|
| `scope` | nein | Was analysiert wird: `session` (Standard), `last-task`, `last-hour` |
| `focus` | nein | Analyse eingrenzen: `skills`, `memory`, `workflow` oder `all` (Standard) |

Beispiele:
- `/retrospective` -- Analyse der gesamten Session
- `/retrospective scope=last-task focus=skills` -- nur Skill-Verbesserungen für die letzte Aufgabe
- `/retrospective focus=memory` -- nur Vorschläge zu Gedächtnis-Stufe und -Inhalt

## Ablauf

### 1. Session-Daten sammeln

Sammle aus dem aktuellen Gesprächskontext:
- Welche Aufgaben versucht wurden
- Welche Ansätze erfolgreich waren und welche gescheitert sind
- Korrekturen durch den Inhaber und ihre Begründung
- Verwendete Tools/Skills und ihre Wirksamkeit
- Aufgetretene Fehler und wie sie behoben wurden
- Zeit, die in Sackgassen statt in produktive Arbeit geflossen ist

Hol außerdem den externen Stand:

```bash
AGENT_ID="$(echo $BOT_NAME | tr '[:upper:]' '[:lower:]')"
PORT="$(sed -n 's/^WEB_PORT=//p' .env 2>/dev/null | head -1 | tr -d '"')"; PORT="${PORT:-3420}"

# Recent memories written this session
curl -s -H "Authorization: Bearer $(cat store/.dashboard-token)" \
  "http://localhost:$PORT/api/memories?agent=$AGENT_ID&category=hot&limit=20"

# Today's daily log entries
DATE=$(date +%Y-%m-%d)
curl -s -H "Authorization: Bearer $(cat store/.dashboard-token)" \
  "http://localhost:$PORT/api/daily-log?agent=$AGENT_ID&date=$DATE"

# Skills that were referenced or used
ls ~/.claude/skills/ | head -30
```

### 2. Mit dem A/B/C-Raster analysieren

Bewerte für jedes wesentliche Ereignis der Session:

**A -- Was ist passiert?**
Nenne den Fakt: Was wurde versucht, was war das Ergebnis.

**B -- Warum ist es so passiert?**
Grundursache: War es ein fehlender Skill, eine falsche Gedächtnis-Stufe, eine falsche Annahme, eine Lücke bei den Werkzeugen oder ein Kommunikationsproblem?

**C -- Was soll sich ändern?**
Konkrete Maßnahme: neuer Skill, Skill-Patch, Gedächtnis schreiben/aktualisieren, Änderung im Arbeitsablauf oder nichts (wenn das Ergebnis richtig war).

### 3. Verbesserungsvorschläge erstellen

Ordne die Ergebnisse in Kategorien:

#### Skill-Vorschläge
Für jedes Ergebnis, das Skills betrifft:
```
SKILL_ACTION: create | patch | delete
SKILL_NAME: name-of-skill
REASON: why this change helps
CHANGE: what specifically to add/modify/remove
```

Regeln:
- Schlag einen NEUEN Skill nur vor, wenn das Muster 2+ Mal aufgetreten ist oder komplex genug war (5+ Schritte)
- PATCH vor CREATE -- prüf, ob ein bestehender Skill 80 % des Falls abdeckt
- Prüf `~/.claude/skills/.skill-index.md`, bevor du Duplikate vorschlägst

#### Gedächtnis-Vorschläge
Für jedes Ergebnis, das das Gedächtnis betrifft:
```
MEMORY_ACTION: save | update | delete | retier
MEMORY_TIER: hot | warm | cold | shared
CONTENT: what to remember
REASON: why this tier, why now
```

Regeln:
- Korrekturen durch den Inhaber -> immer als warm speichern (stabile Vorliebe)
- Aufgabenspezifische Erkenntnisse -> heiß (verfallen von selbst)
- Architekturentscheidungen -> kalt (langfristige Referenz)
- Agentenübergreifende Erkenntnisse -> shared

#### Arbeitsablauf-Vorschläge
Für Prozessverbesserungen, die weder zu Skills noch zum Gedächtnis passen:
```
WORKFLOW_CHANGE: description of the process change
APPLIES_TO: this agent | all agents | specific agent
REASON: what problem it solves
```

### 4. Dem Inhaber zur Freigabe vorlegen

Formatiere die Ausgabe als knappe Maßnahmenliste:

```
## Retrospective Summary

Session: [brief description]
Duration: ~[estimate]
Key events: [count] tasks, [count] corrections, [count] errors

### Proposed Changes

#### Skills
1. [PATCH] skill-name: add X because Y
2. [CREATE] new-skill: handles Z pattern (seen 3x this session)

#### Memory
1. [SAVE warm] "user prefers X over Y" -- correction at [context]
2. [RETIER hot->cold] "project Z deadline" -- no longer active

#### Workflow
1. [ALL AGENTS] Always check CI before merging -- 2 failed merges this session

Apply all? (y/n/select)
```

### 5. Freigegebene Änderungen umsetzen

Nach Freigabe durch den Inhaber:
- Skills: SKILL.md-Dateien anlegen/patchen, `.skill-index.md` neu erzeugen
- Gedächtnis: über die Gedächtnis-API schreiben/aktualisieren
- Arbeitsablauf: CLAUDE.md aktualisieren oder Agenten-Nachricht an die betroffenen Agenten

Protokolliere die Retrospektive nach der Umsetzung im Tagesprotokoll:
```bash
PORT="$(sed -n 's/^WEB_PORT=//p' .env 2>/dev/null | head -1 | tr -d '"')"; PORT="${PORT:-3420}"
curl -s -X POST -H "Authorization: Bearer $(cat store/.dashboard-token)" \
  http://localhost:$PORT/api/daily-log \
  -H "Content-Type: application/json" \
  -d "{\"agent_id\":\"$AGENT_ID\",\"content\":\"## $(date +%H:%M) -- Retrospective\n[count] skill changes, [count] memory updates, [count] workflow changes applied.\"}"
```

## Stolperfallen

- Wende Änderungen NICHT ohne Freigabe des Inhabers automatisch an -- leg sie immer zuerst vor
- Lege KEINE Skills für einmalige Aufgaben an, die sich nicht wiederholen
- Speichere flüchtigen Debugging-Kontext NICHT als kalte Erinnerung
- Wenn die Session unkompliziert und ohne Probleme verlief, sag das und überspring den Rest -- nicht jede Session braucht Änderungen
- Halte Vorschläge umsetzbar und konkret -- "bei X besser werden" ist kein Vorschlag

## Verhältnis zu bestehenden Mechanismen

| Mechanismus | Rolle der Retrospektive |
|-----------|---------------------|
| memoria-heartbeat | Die Retrospektive ist die eigenständige, gründlichere Version. Der Heartbeat macht A/B/C nebenbei; die Retrospektive macht es gründlich, mit Freigabe des Inhabers |
| skill-factory | Die Retrospektive schlägt Skills vor; skill-factory legt sie an. Die Retrospektive kann skill-factory für CREATE-Maßnahmen aufrufen |
| DREAM.md | Nächtliche Konsolidierung. Die Retrospektive läuft auf Anfrage, sofort |
| /handoff | Die Retrospektive analysiert, die Übergabe gibt die Arbeit weiter. Unterschiedliche Zwecke |
