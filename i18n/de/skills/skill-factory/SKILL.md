---
name: skill-factory
description: Macht aus jedem Workflow, jedem Gespräch oder jedem vorgeführten Ablauf eine wiederverwendbare SKILL.md. Verwende ihn, wenn der Inhaber "turn this into a skill", "make a skill from this", "save this workflow", "remember how to do this" sagt, oder nach Abschluss einer komplexen mehrstufigen Aufgabe, die wiederholbar sein soll. Löst auch aus bei `tanítsd meg magad`, `jegyezd meg ezt a folyamatot`, `csinálj ebből skill-t`.
---

# Skill Factory

Wandle vorgeführte Workflows in wiederverwendbare Skills um. Das ist ein Meta-Skill: Er erstellt andere Skills.

## Wann verwenden

- Der Inhaber bittet ausdrücklich darum, aus einem Workflow einen Skill zu erstellen
- Der Inhaber sagt "remember how to do this" oder "save this process"
- Nach einer komplexen Aufgabe (5+ Tool-Aufrufe), die wiederverwendbar sein könnte
- Wenn der Inhaber dein Vorgehen korrigiert und die Korrektur verallgemeinerbar ist
- Ungarische Auslöser: `tanítsd meg magad`, `csinálj skill-t`, `jegyezd meg`

## Vorgehen

### Schritt 1: Den Workflow herausarbeiten

Analysiere das aktuelle Gespräch (oder den angegebenen Workflow) und bestimme:

1. **Auslösebedingungen**: Wann soll dieser Skill aktiv werden?
2. **Eingabe**: Was braucht der Skill, um loszulegen?
3. **Schritte**: Was sind die konkreten Schritte (in Reihenfolge)?
4. **Verwendete Tools**: Welche Tools/Befehle waren beteiligt?
5. **Entscheidungspunkte**: Wo musstest du Entscheidungen treffen?
6. **Fehlerbehandlung**: Was ist schiefgelaufen und wie wurde es behoben?
7. **Ausgabe**: Was ist das erwartete Ergebnis?

### Schritt 2: Verallgemeinern

Kopiere nicht einfach den konkreten Einzelfall. Abstrahiere ihn:

- Ersetze konkrete Dateinamen durch Muster wie `[input-file]`
- Ersetze konkrete URLs durch Muster wie `[target-url]`
- Bestimme, welche Teile konstant und welche variabel sind
- Notiere Voraussetzungen oder Abhängigkeiten
- Denk an Grenzfälle, die der ursprüngliche Workflow nicht abgedeckt hat

### Schritt 3: SKILL.md schreiben

**Zuerst das Wo.** Der Block unten schreibt in DEINEN EIGENEN Ordner, für einen Skill, den nur du nutzt. Führe ihn NICHT aus für einen Skill,
der für alle Agenten gedacht ist, für eine Korrektur an einem globalen Skill, oder wenn du der Hauptagent bist (dessen Arbeitsverzeichnis ist die
Projektwurzel, deren `.claude/skills` jeder Sub-Agent lädt): Entwirf diese außerhalb aller Skills-Ordner und schlage
sie vor, wie es der Hinweis nach dem Block sagt.

```bash
SKILL_NAME="[kebab-case-name]"
mkdir -p .claude/skills/$SKILL_NAME

cat > .claude/skills/$SKILL_NAME/SKILL.md << 'EOF'
---
name: [skill-name]
description: [What it does + when to trigger. Be specific and "pushy" -- include multiple trigger phrases so the skill activates when needed.]
---

# [Skill Name]

## When to Use
[List concrete trigger conditions and contexts]

## Prerequisites
[Dependencies, tools, access needed -- skip if none]

## Procedure
1. [First step -- be specific, include commands]
2. [Second step]
...

## Pitfalls
- **[Problem]**: [How to solve it]

## Verification
- [How to confirm the result is correct]

## Examples
**Example 1:**
Input: [what the user said]
Output: [what was produced]
EOF
```

Das schreibt den Skill in DEINEN EIGENEN Ordner (das `.claude/skills` deines Arbeitsverzeichnisses), den nur du lädst. Ein Skill
für alle Agenten oder eine Korrektur an einem bestehenden globalen Skill (`~/.claude/skills`) wird dort nie direkt geschrieben: Schick die
vollständige SKILL.md an `POST /api/skills/propose` (Body `{"name": ..., "skill_md": ..., "reason": ...}`, mit dem Dashboard-Token).
Der Vorschlag wartet in Quarantäne, bis der Inhaber ihn freigibt; bei einem bestehenden Namen wird er zum Ersatz, und die Freigabe sichert die
alte Version; bei einem Ersatz bleiben die anderen Dateien des live geschalteten Skills erhalten. Ein Vorschlag enthält nur die SKILL.md: Ein NEUER
globaler Skill, der Skripte oder Referenzen braucht, ist die Entscheidung des Inhabers (frag ihn; er kann auf der
Seite "Skills" des Dashboards ein Archiv importieren, das ebenfalls in Quarantäne kommt). Der Hauptagent hat keinen privaten Ordner, deshalb schlägt er immer vor.

### Schritt 4: Unterstützende Dateien hinzufügen (falls nötig)

Wenn der Workflow Skripte oder Vorlagen umfasst:

```bash
mkdir -p .claude/skills/$SKILL_NAME/scripts
mkdir -p .claude/skills/$SKILL_NAME/references
```

- `scripts/`: Ausführbarer Code für deterministische/wiederkehrende Aufgaben
- `references/`: Dokumentation, die bei Bedarf in den Kontext geladen wird
- `assets/`: Vorlagen, Icons oder andere statische Dateien

### Schritt 5: Den Linter ausführen (Pflicht)

Prüfe den neuen oder geänderten Skill gegen Anthropics "Skill authoring best practices" (https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices):

```bash
L=../../scripts/skill-lint.mjs; [ -f "$L" ] || L=scripts/skill-lint.mjs   # sub-agent cwd: agents/<name>/; main agent: the install root
node "$L" .claude/skills/$SKILL_NAME
```

Wenn er einen Befund meldet (Exit-Code ungleich null), behebe ihn und führe ihn erneut aus, bis er sauber ist. Die Regeln, die er prüft:
- "Keep SKILL.md body under 500 lines for optimal performance" (der Body nach dem Frontmatter).
- "For reference files longer than 100 lines, include a table of contents at the top" (eine `references/`-Datei mit mehr als 100 Zeilen).
- "Keep references one level deep from SKILL.md": Jede unterstützende Datei ist von der SKILL.md selbst aus verlinkt, nicht nur von einer anderen unterstützenden Datei.
- Jeder relative Markdown-Link in der SKILL.md zeigt auf eine existierende Datei.

Der Linter meldet nur; er schreibt nie etwas um. Schreib einen Skill, der aus einer externen Quelle installiert wurde, nicht wegen der Linter-Befunde um.

### Schritt 6: Skill-Index aktualisieren

```bash
bash scripts/skill-index.sh
```

### Schritt 7: Validieren

Teste den Skill gedanklich:
- Würde die Beschreibung bei einer realistischen Nachricht des Inhabers auslösen?
- Sind die Schritte klar genug, um ihnen ohne den ursprünglichen Kontext zu folgen?
- Sind Grenzfälle in den Stolperfallen abgedeckt?
- Ist der Body der SKILL.md unter 500 Zeilen, und besteht der Linter (Schritt 5)?

## Stolperfallen

- **Überanpassung an ein Beispiel**: Speichere nicht nur genau die Schritte, die du gemacht hast. Verallgemeinere, damit es auch für ähnliche, aber andere Eingaben funktioniert.
- **Zu vage Beschreibungen**: Das Feld description ist der wichtigste Auslöser. Sei konkret und nimm mehrere Formulierungen auf.
- **Fehlende Fehlerbehandlung**: Wenn du im ursprünglichen Workflow auf Fehler gestoßen bist, dokumentiere sie in den Stolperfallen.
- **Zu lang**: Halte die SKILL.md unter 500 Zeilen. Verschiebe umfangreiche Inhalte in das Unterverzeichnis `references/`.
- **Doppelte Skills**: Prüfe vor dem Erstellen `~/.claude/skills/.skill-index.md` auf bestehende ähnliche Skills. Patche lieber, statt einen neuen zu erstellen.

## Qualitäts-Checkliste für Skills

Prüfe vor dem Abschluss:
- [ ] Die Beschreibung enthält mehrere Auslöse-Formulierungen
- [ ] Die Schritte sind nummeriert und konkret
- [ ] Die Befehle sind kopierbar (kein Pseudocode)
- [ ] Variablen sind deutlich mit `[brackets]` markiert
- [ ] Der Abschnitt Stolperfallen hat mindestens einen Eintrag
- [ ] Der Abschnitt Überprüfung erklärt, wie man den Erfolg bestätigt
- [ ] Unter 500 Zeilen, und `skill-lint` meldet keinen Befund
