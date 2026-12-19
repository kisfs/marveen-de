---
name: skill-management
description: Skills auflisten, ansehen, erstellen, patchen oder löschen. Deine eigenen (der .claude/skills-Ordner deines Arbeitsverzeichnisses) änderst du direkt; die globalen (~/.claude/skills/) liest du hier und änderst sie nur über einen Vorschlag. Verwende ihn, wenn der Inhaber nach den verfügbaren Skills fragt, einen bestehenden Skill ändern will oder wenn eine Retrospektive Skill-Änderungen vorschlägt. Startet beim Befehl "/skills" oder bei Retrospektive-Schritten, die Skills betreffen.
---

# Skill-Verwaltung -- CRUD für die Skill-Bibliothek

## Wann verwenden

- Der Inhaber fragt "what skills do I have?" oder "list skills"
- Der Inhaber will den Inhalt eines bestimmten Skills ansehen
- Eine `/retrospective` schlägt CREATE-, PATCH- oder DELETE-Aktionen an Skills vor
- Der Inhaber sagt "update skill X" oder "fix skill Y"
- Regelmäßige Prüfung: veraltete oder doppelte Skills finden

## Argumente

| Argument | Pflicht | Beschreibung |
|----------|----------|-------------|
| `action` | JA | Eines von: `list`, `show`, `create`, `patch`, `delete`, `audit` |
| `name` | bei show/patch/delete | Name des Skill-Ordners (z. B. `github-pr-rebase-merge`) |
| `scope` | nein | `own` (Standard, ./.claude/skills/ in deinem Arbeitsverzeichnis: diese änderst du direkt) oder `global` (~/.claude/skills/: hier gelesen, nur als Vorschlag geändert) |

Beispiele:
- `/skills action=list` -- alle Skills mit Beschreibung auflisten
- `/skills action=show name=github-pr-rebase-merge` -- die vollständige SKILL.md anzeigen
- `/skills action=create name=new-skill` -- interaktive Skill-Erstellung
- `/skills action=patch name=existing-skill` -- bestimmte Abschnitte ändern
- `/skills action=delete name=old-skill` -- mit Bestätigung entfernen
- `/skills action=audit` -- veraltete, doppelte oder zu große Skills finden

## Ablauf

### action=list

```bash
for SKILL_DIR in "./.claude/skills" "${HOME}/.claude/skills"; do
  echo "=== Skills in $SKILL_DIR ==="
  for dir in "$SKILL_DIR"/*/; do
    skill_file="$dir/SKILL.md"
    if [ -f "$skill_file" ]; then
      name=$(basename "$dir")
      # Extract description from frontmatter
      desc=$(sed -n '/^description:/{ s/^description: *//; p; q; }' "$skill_file")
      printf "  %-35s %s\n" "$name" "$desc"
    fi
  done
done
```

Zeige es als kompakte Tabelle, eigene und globale getrennt. Ein eigener Skill überdeckt einen globalen mit demselben Namen.

### action=show

1. Lies `./.claude/skills/{name}/SKILL.md` (eigener) oder `~/.claude/skills/{name}/SKILL.md` (globaler)
2. Wenn es einen Unterordner `references/` gibt, liste auch diese Dateien auf
3. Zeige den vollständigen Inhalt

### action=create

Ablauf der interaktiven Skill-Erstellung:

1. Frag nach dem Auslöse-Kontext: "When should this skill activate?"
2. Frag nach den Ablaufschritten: "What does it do, step by step?"
3. Erzeuge die SKILL.md mit korrektem Frontmatter:

```markdown
---
name: {name}
description: {one-line, specific about triggers}
---

# {Title}

## When to use
{Concrete triggers and contexts}

## Procedure
1. {Step}
2. {Step}
...

## Pitfalls
- {Known issues, if any}
```

4. Eigener (Standard): schreib `./.claude/skills/{name}/SKILL.md` in deinem Arbeitsverzeichnis.
   Für alle Agenten (global): schreib NICHT nach `~/.claude/skills/`; schick ihn als Vorschlag (siehe "Einen globalen Skill ändern").
5. Eigener: aktualisiere deinen Index (siehe "Skill-Index neu erzeugen")

Regeln:
- Halte die SKILL.md unter 500 Zeilen
- Umfangreiches Referenzmaterial gehört in den Unterordner `references/`
- Die Beschreibung muss konkret genug für das L0-Matching sein (nicht "does stuff")
- Die Ablaufschritte müssen konkret und ausführbar sein

### action=patch

Gezielte Änderung eines bestehenden Skills:

1. Lies die aktuelle SKILL.md. Ein eigener Skill wird an Ort und Stelle gepatcht; ein globaler wird nie dort bearbeitet, wo er liegt:
   der GESAMTE korrigierte Text geht als Vorschlag unter demselben Namen (siehe "Einen globalen Skill ändern")
2. Bestimme den zu ändernden Abschnitt anhand der Eingabe des Inhabers oder des Retrospektive-Vorschlags
3. Führe eine gezielte Änderung durch (alter Text -> neuer Text), kein vollständiges Neuschreiben
4. Wenn du eine Stolperfalle ergänzt, die sich erst im Betrieb gezeigt hat, hänge sie an den Abschnitt Stolperfallen (Pitfalls) an
5. Halte den Grund des Patches im Abschnitt Stolperfallen fest, wenn er aus einer Fehlerbehebung stammt

Regeln:
- Schreib nie den ganzen Skill für eine kleine Änderung neu
- Behalte bestehende Stolperfallen und Ablaufschritte bei, außer du entfernst sie ausdrücklich
- Wenn der Patch die Auslöser ändert, aktualisiere auch die Beschreibung im Frontmatter

### action=delete

1. Zeige zuerst den Inhalt des Skills
2. Bitte um Bestätigung: "Delete skill '{name}'? This removes the entire directory."
3. Nach Bestätigung, NUR bei einem EIGENEN Skill:
```bash
rm -rf "./.claude/skills/${NAME}"
```
   (Manche Agenten-Profile verbieten `rm`: dann frag den Hauptagenten.) Einen globalen Skill löscht kein Agent: Ob er
   aus der Flotte entfernt wird, entscheidet der Inhaber, auf der Skills-Seite des Dashboards.
4. Aktualisiere deinen Index (siehe "Skill-Index neu erzeugen")

Regeln:
- Lösche nie, ohne vorher den Inhalt zu zeigen
- Lösche nie ohne ausdrückliche Bestätigung des Inhabers
- Wenn andere Skills auf den Skill verweisen, warne vor dem Löschen

### action=audit

Umfassende Gesundheitsprüfung der Skill-Bibliothek:

1. **Erkennung veralteter Skills**: Skills, auf die keine CLAUDE.md verweist und die seit 60+ Tagen keine Git-Aktivität haben
```bash
for dir in ~/.claude/skills/*/; do
  name=$(basename "$dir")
  skill_file="$dir/SKILL.md"
  if [ -f "$skill_file" ]; then
    mod_date=$(stat -f '%Sm' -t '%Y-%m-%d' "$skill_file" 2>/dev/null || stat -c '%y' "$skill_file" 2>/dev/null | cut -d' ' -f1)
    echo "$mod_date  $name"
  fi
done | sort
```

2. **Erkennung von Duplikaten**: Skills mit sich überschneidenden Beschreibungen oder Auslösern
```bash
for dir in ~/.claude/skills/*/; do
  skill_file="$dir/SKILL.md"
  if [ -f "$skill_file" ]; then
    desc=$(sed -n '/^description:/{ s/^description: *//; p; q; }' "$skill_file")
    echo "$(basename "$dir"): $desc"
  fi
done
```
Prüfe die inhaltlichen Überschneidungen von Hand.

3. **Größenprüfung**: Skills über 500 Zeilen, die umgebaut werden sollten
```bash
for dir in ~/.claude/skills/*/; do
  skill_file="$dir/SKILL.md"
  if [ -f "$skill_file" ]; then
    lines=$(wc -l < "$skill_file")
    if [ "$lines" -gt 500 ]; then
      echo "OVERSIZED ($lines lines): $(basename "$dir")"
    fi
  fi
done
```

4. **Index-Abgleich**: Prüfe, ob `.skill-index.md` mit den tatsächlichen Ordnern übereinstimmt
```bash
if [ -f ~/.claude/skills/.skill-index.md ]; then
  echo "Index exists, checking sync..."
  # Compare index entries vs actual directories
  indexed=$(grep -oP '(?<=\[)[^\]]+' ~/.claude/skills/.skill-index.md | sort)
  actual=$(ls -d ~/.claude/skills/*/ 2>/dev/null | xargs -I{} basename {} | sort)
  diff <(echo "$indexed") <(echo "$actual")
fi
```

Zeige die Ergebnisse so:
```
## Skill Audit Results

Total skills: {count} (global) + {count} (local)
Disk usage: {size}

### Issues Found
- [STALE] skill-name: last modified 2025-01-15 (130 days ago)
- [DUPLICATE] skill-a / skill-b: overlapping trigger "when deploying..."
- [OVERSIZED] skill-name: 720 lines (max 500)
- [UNINDEXED] skill-name: exists on disk but not in .skill-index.md

### Recommended Actions
1. DELETE skill-a (superseded by skill-b)
2. PATCH skill-c: move 300 lines to references/
3. REINDEX: regenerate .skill-index.md
```

## Skill-Index neu erzeugen

Wenn deine eigenen Skills erstellt, gepatcht oder gelöscht werden, erzeuge DEINEN Index neu: Ruf das `scripts/skill-index.sh` der Installation
mit deinem Arbeitsverzeichnis als Argument auf (der genaue Pfad steht in deiner CLAUDE.md). Es schreibt
`./.claude/skills/.skill-index.md` und führt dabei die globalen Skills mit deinen zusammen. Den globalen Index
(`~/.claude/skills/.skill-index.md`) schreibst nicht du.

## Einen globalen Skill ändern

`~/.claude/skills/` wird von jedem Agenten geladen, deshalb kannst du einen neuen globalen Skill oder eine Korrektur daran nur als Vorschlag einreichen:

1. Schreib die vollständige SKILL.md als Entwurf in dein Arbeitsverzeichnis (z. B. `./.claude/skill-javaslat/SKILL.md`);
   bei einer Korrektur geh vom aktuellen Text aus (`cat ~/.claude/skills/{name}/SKILL.md`) und schick den GESAMTEN korrigierten Text
2. Schreib die Begründung in ein oder zwei Sätzen in eine Datei daneben
3. Schick ihn mit dem Dashboard-Helfer, den deine CLAUDE.md nennt (`marveen-api.sh`), mit dem Verb `skill-propose`:
   `skill-propose {name} <draft SKILL.md> --reason-file <reason file>` (es ruft `POST /api/skills/propose` auf)

Ob er sofort live geht oder auf die Freigabe des Inhabers wartet, hängt vom Skill-Quarantäne-Schalter der Installation ab; das
Feld `live` der Antwort zeigt, was davon zutrifft. Gibt es den Namen schon, ersetzt der Vorschlag den bisherigen Skill, und die alte Version wird gesichert.

## Stolperfallen

- Schreib NICHT nach `~/.claude/skills/`, in den `.claude/skills/` eines anderen Agenten oder in den `.claude/skills/` des Installationsstamms: jeden
  davon laden auch andere Sessions als deine, und das Schreib-Gate eines Sub-Agenten verweigert dort das Schreiben. Dein eigener Ordner ist frei.
- Der Hauptagent hat keinen privaten Skill-Ordner: sein Arbeitsverzeichnis ist der Installationsstamm, also wird sein `./.claude/skills`
  auch von jedem Sub-Agenten geladen. Deshalb schlägt auch der Hauptagent jeden neuen oder geänderten Skill vor.
- Lösche Skills NICHT automatisch ohne Bestätigung des Inhabers
- Erstelle KEINE Skills für einmalige Aufgaben (prüfe die Regel: mindestens zwei Vorkommen)
- Audit-Ergebnisse sind Empfehlungen, sie werden nicht automatisch ausgeführt
- Die `.skill-index.md` dient nur dem L0-Matching; die vollständige SKILL.md ist L1
- Unter macOS weicht die `stat`-Syntax von Linux ab; die Audit-Befehle behandeln beide
- Wenn ein Skill auf externe APIs oder Tokens verweist, schreib nie die tatsächlichen Werte hinein

## Verhältnis zu anderen Mechanismen

| Mechanismus | Rolle von Skill-management |
|-----------|------------------------|
| retrospective | Retrospective schlägt Änderungen vor; Skill-management führt sie aus |
| CLAUDE.md | CLAUDE.md verweist auf Skills; Skill-management pflegt die Bibliothek |
| .skill-index.md | Skill-management erzeugt sie nach Änderungen neu |
| seed-skills/ | Seed-Skills sind Vorlagen; einmal installiert werden sie zu normalen Skills, die hier verwaltet werden |
