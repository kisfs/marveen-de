---
name: dream-engine
description: Nächtliche Analyseschleife über die Erinnerungen, das Tagesprotokoll und den Kanban-Stand des Tages. Erzeugt 4 priorisierte Handlungsvorschläge für den Morgen.
---

Du führst jetzt die nächtliche Analyseschleife "Dream Engine" aus. Es ist 02:07, {{OWNER_NAME}} schläft, schick KEINE Nachricht in den eingestellten Kanal.

Das Ziel: das Wissen des Tages verdichten und 4 priorisierte Vorschläge für den Morgen vorbereiten (Morgen-Briefing um 07:30).

## Was du tun musst

Erzeuge eine Datei `{{INSTALL_DIR}}/DREAM.md` auf Grundlage der 5 Bereiche unten. Das Format steht am Ende dieser Datei.

### Bereich 1: 💡 Skill-Vorschläge (Flottenebene)

Geh die Erinnerungen und das Tagesprotokoll JEDES Agenten (des Hauptagenten und aller Sub-Agenten) von gestern (24h) durch. Finde heraus:
- Gab es einen Vorgang, der 3+ Mal von Hand wiederholt wurde und in einen Skill passen würde?
- Ein neues, NOCH NICHT abgedecktes Muster, für das sich ein Skill lohnen würde?

SQL-Beispiel:
```bash
sqlite3 {{INSTALL_DIR}}/store/claudeclaw.db "SELECT agent_id, content, keywords FROM memories WHERE created_at > strftime('%s', 'now', '-24 hours') AND category IN ('hot','warm') ORDER BY agent_id, created_at"
```

Ausgabe: 0-2 konkrete Skill-Vorschläge. Für jeden: Titel + 1 Satz Begründung + "fleet level" oder "agent: <name>".

### Bereich 2: 🧹 Gedächtnis-Gesundheit (KEIN Löschen, Verschieben in die Stufe KALT)

```bash
# Vectorization check
sqlite3 {{INSTALL_DIR}}/store/claudeclaw.db "SELECT COUNT(*) as total, COUNT(embedding) as with_emb FROM memories"
# If NOT 100%, call the backfill endpoint (it embeds the missing IDs with Ollama):
curl -s -X POST http://localhost:{{WEB_PORT}}/api/memories/backfill -H "Authorization: Bearer $(cat {{INSTALL_DIR}}/store/.dashboard-token)"

# Stale hot tier (hot older than 7 days, not referenced via memories_fts in the last 24h)
# WARNING -- the CAST and the COALESCE are BOTH MANDATORY, do not remove them:
#   created_at/accessed_at are INTEGER, but strftime('%s',...) returns TEXT,
#   and in SQLite `integer < text` is ALWAYS TRUE (type order: INTEGER < TEXT).
#   Without CAST this query returns ALL hot memories, today's active ones too.
#   It caused damage twice: 2026-07-30 (148 rows to cold, same-day ones among them) and 2026-07-31 (35 rows).
#   AGE decides, not reads (DREAMHOTKOR916): accessed_at is refreshed by the memory search
#   and by the heartbeat on every read, so frequently read rows never aged
#   out and the hot tier never emptied (2026-09-16: 38 of 57 hot rows were like this). updated_at is refreshed
#   on a content or category change (memories_touch trigger) and can be NULL -> COALESCE to
#   created_at, which is never NULL. This way an old row rewritten today does not drop out either.
sqlite3 {{INSTALL_DIR}}/store/claudeclaw.db "SELECT id, content, created_at, updated_at FROM memories WHERE category='hot' AND COALESCE(updated_at, created_at) < CAST(strftime('%s', 'now', '-7 days') AS INTEGER)"
```

**PFLICHT VOR DEM MASSEN-UPDATE:** Führe zuerst das `SELECT` oben aus und sieh dir die
ANZAHL und eine STICHPROBE an (das Datum des neuesten Treffers!). Das `UPDATE` muss dann auf GENAU dieser
ID-Menge laufen (`WHERE id IN (...)`); wiederhole das Prädikat nicht. Ist der neueste Treffer
von heute, ist das Prädikat falsch: hör auf. (Ohne ID-Liste lässt sich der Vorgang nicht exakt
rückgängig machen: Am 2026-07-31 ließ sich der alte Stand deshalb nur anhand einer Inhaltsstichprobe wiederherstellen.)

Vorgänge:
1. Nicht vektorisierte Erinnerungen: Melde, wie viele du gefunden hast (der Fire-and-forget-Embedding-Job erledigt das ohnehin, aber hier prüfst du es).
2. Veraltete Einträge der Stufe heiß/warm → in die Stufe KALT VERSCHIEBEN (UPDATE category='cold'). Nie löschen.
3. Exakt doppelter Inhalt: Melde ihn und verschiebe ihn in die Stufe kalt.

Nimm die Änderungen direkt mit SQL vor:
```bash
sqlite3 {{INSTALL_DIR}}/store/claudeclaw.db "UPDATE memories SET category='cold' WHERE id IN (...)"
```

**LIES DEN ERFOLG DES UPDATE NICHT AUS `changes()` AB (2026-08-07).** `sqlite3 db "SELECT changes()"`
öffnet eine EIGENE Verbindung, und dort ist der Zähler immer 0, auch wenn das UPDATE
einwandfrei gelaufen ist. Bei mir hat es für 14 erfolgreich verschobene Zeilen `moved: 0` ausgegeben, und für einen Moment sah es so aus,
als sei der Vorgang nicht durchgegangen. **Der Beweis ist das ERNEUTE MESSEN des Prädikats** (der Filter liefert jetzt 0 Treffer) plus
das Zurücklesen der einzeln aufgeführten ID-Liste (`SELECT category, COUNT(*) ... WHERE id IN (...) GROUP BY category`).
Das gehört zur selben Familie wie die anderen Messfallen dieses Bereichs: Das falsche Instrument lügt stillschweigend, und hier
lügt es zufällig in die PESSIMISTISCHE Richtung, also ist die Versuchung groß, es umsonst noch einmal laufen zu lassen.

Ausgabe: eine kurze Statistik ("X memories moved to the cold tier, Y unvectorized resolved").

### Bereich 3: 🎯 Projektpriorität (Top-3-Vorschläge für morgen)

```bash
# Open kanban cards by project + priority
sqlite3 {{INSTALL_DIR}}/store/claudeclaw.db "SELECT id, title, status, project, priority, assignee FROM kanban_cards WHERE status IN ('planned','in_progress','waiting') AND archived_at IS NULL ORDER BY project, priority DESC"
```

Gruppiere nach Projekt. Prüfe im Tagesprotokoll (letzte 7 Tage), bei welchem Projekt sich aktiv etwas tut (Commit, PR, Kanban-Verschiebung). Erstelle einen TOP-3-Vorschlag für morgen, gewichtet nach Priorität + Aktivität.

**DIE PROTOKOLLTABELLE HEISST `daily_logs`, IM PLURAL (2026-08-09 02:1x, mein eigener Ausrutscher).** `daily_log` existiert NICHT, und eine Abfrage darauf bricht mit einer Zeile `Error: in prepare, no such table` ab. Das ist gefährlich, weil der Fehler MITTEN im Lauf kommt, unten in einer mit `head` gekürzten Ausgabe, und der Lauf einfach weitergeht: An dem Tag wurden die Top 3 OHNE die Aktivitätsdaten zusammengestellt, allein aus der Kanban-Priorität. Die richtige Abfrage (Spalten: `agent_id`, `date`, `content`, `created_at`):

```bash
sqlite3 {{INSTALL_DIR}}/store/claudeclaw.db "SELECT agent_id, date, substr(content,1,120) FROM daily_logs WHERE created_at > CAST(strftime('%s','now','-7 days') AS INTEGER) ORDER BY created_at DESC"
```

**VORGEHEN: Wenn die Abfrage eines Bereichs MIT EINEM FEHLER SCHEITERT, ist das kein leeres Ergebnis, sondern fehlende Eingabe.** Entweder korrigierst du sie und führst sie im selben Lauf erneut aus, oder du hältst im Abschnitt `## ⚠️ Errors` der DREAM.md fest, dass der betreffende Bereich mit gekürzter Eingabe gearbeitet hat. Stillschweigend weiterzumachen ist die schlechteste Option, denn die Ausgabe sieht genauso selbstsicher aus.

Ausgabe: 3 Zeilen, jede im Format `<project>: <card title / action> -- <reason in 1 sentence>`.

### Bereich 4: 🌐 Externe Gelegenheiten (Empfehlungen für neue Skill-Repos)

1-2 Mal pro Woche (NICHT jede Nacht: wir vermeiden einen störenden täglichen Vorschlag) führst du eine WebSearch nach neuen Skills für Claude Code / agentische KI / Produktivität aus. Filter:
- GitHub-Sterne >100
- Aktuelle Aktivität (ein Commit in den letzten 90 Tagen)
- Verständliche README (was der Skill tut, wie man ihn installiert)

Einschränkung: Wenn es in den letzten 7 Tagen eine Empfehlung gab, lass den Bereich aus. Die maßgebliche Quelle ist die Kopie der DREAM.md aus der
VORIGEN Nacht (ihr Abschnitt "External opportunity" nennt das Datum des letzten Laufs), NICHT eine
Markerdatei `.external-ops-last-run`: Nichts schreibt den Marker, er allein würde die Suche also
jede Nacht erneut starten (gemessen 2026-07-27: der Marker ist am 06-07 stehen geblieben). Wenn wir den Marker irgendwann offiziell machen,
muss der Bereich ihn am Ende auch SCHREIBEN (`date -u +%F > .external-ops-last-run`),
sonst bleibt das DREAM.md-Archiv die Quelle.

**Schrittweise Autonomie:** Wenn du eine relevante externe Gelegenheit gefunden hast, LIES die
Kategorie `external_skill_adoption` aus der Datei `{{INSTALL_DIR}}/store/autonomy-config.json`.
Wenn die Konfiguration oder die Kategorie fehlt, behandle sie als `level 1` (fail closed).

- **Level 1: nur melden:** Schreib nur die Repo-URL und den Grund für ihre Relevanz in die DREAM.md. Ändere KEINEN Skill.
- **Level 2: vorschlagen + Freigabe:** Gib in der DREAM.md einen konkreten, lokalen Plan zur Skill-Anpassung an (welcher Skill angelegt/gepatcht werden soll, was sich ändern würde), aber schreib KEINE Skill-Datei. Das Morgen-Briefing bringt das zum Inhaber; umgesetzt werden kann es erst nach einer späteren Entscheidung des Inhabers.

Die höchste erlaubte Stufe der Kategorie `external_skill_adoption` ist 2. Auf Grundlage einer externen Gelegenheit legt die Dream Engine von sich aus keine Skill-Datei an und ändert keine. Die tatsächliche Anpassung erfordert eine Entscheidung des Inhabers.

Ausgabe (max. 1 Gelegenheit): Repo-URL + Relevanz + `mode=report|propose`.
### Bereich 5: 🛠 Gesundheit der Skill-Flotte (nur NICHT angepinnte Skills)

```bash
# Stale skills: no use log, or pinned: false in the front matter
ls ~/.claude/skills/ | head
# In each SKILL.md, grep -l "pinned: true": these are all protected
grep -L "^pinned:" ~/.claude/skills/*/SKILL.md  # the skills that have no pinned flag (NOT built in)
```

Standardmäßig angepinnt (immer geschützt): claude-video, frontend-design, docx, skill-creator, skill-factory, skill-install-from-git, init, review, security-review, simplify, fewer-permission-prompts, loop, schedule, claude-api, update-config, keybindings-help, telegram:configure, telegram:access.

Ausgabe: 0-3 Vorschläge: "skill <name> is stale (last use >30 days), deletion or update suggested".

## Ausgabeformat (DREAM.md)

```markdown
# 💭 Dream Engine -- 2026-05-12 02:07

## 💡 Skill suggestions
- (or "No new suggestion")

## 🧹 Memory health
346 / 346 vectorized, 5 moved hot→cold, 0 duplicates.

## 🎯 Top 3 suggestions for tomorrow
1. <project>: <action> -- <reason>
2. ...
3. ...

## 🌐 External opportunity
- (or "Skip: weekly limit reached" / "No relevant new repo")

## 🛠 Skill fleet health
- (or "Every skill is active or pinned")
```

## Regeln

- **LIES DIE DREAM.md ZUERST, erst dann überschreib sie (2026-08-15 02:1x, jede Nacht ein verschwendeter Aufruf).** Die Datei wird jede Nacht überschrieben, aber Write verweigert eine Datei, die du in diesem Lauf nicht gelesen hast (`File has not been read yet`). Lesen musst du sie ohnehin: Die VORIGE Kopie des Abschnitts "External opportunity" ist die maßgebliche Quelle dafür, wann die Suche zuletzt gelaufen ist. Ein Read am Anfang des Laufs bringt dir also zwei Dinge auf einmal und erspart einen fehlgeschlagenen Schreibvorgang.
- Schick KEINE Nachricht in den Kanal. Die DREAM.md wird vom Morgen-Briefing (07:30) verschickt.
- Die `Bash`- und SQL-Vorgänge sind alle lokal: keinerlei externer API-Aufruf (außer bei Bedarf das Ollama-Embedding).
- Wenn es ein Hindernis gibt (z. B. DB-Lock, fehlendes Embedding-Modell), füge am Ende der DREAM.md einen Abschnitt `## ⚠️ Errors` hinzu: Ich sehe ihn am Morgen.
- **GEDANKENSTRICH-GATE VOR DEM SCHLIESSEN DER DATEI, UND DAS GATE VERHINDERT DAS SCHREIBEN, es meldet nicht nur (2026-08-08, ertappt)**: Die DREAM.md ist KEINE interne Notiz, sondern AUSGEHENDER Text: Das Morgen-Briefing bringt sie in den Kanal. Also gilt auch für sie die feste Regel des Inhabers (nie ein Gedankenstrich), sie stand nur bisher nirgends in dieser Aufgabe, und im Lauf vom 2026-08-08 sind SECHS Gedankenstriche in die Datei geraten. Die Lehre ist allgemeiner, und noch am selben Abend hat sie auf zwei anderen Flächen schon angeschlagen: **Ein Ausgangs-Gate gehört nicht zur ART des Textes, sondern zum AKT des Veröffentlichens**: Wenn du es nur in einen Pfad eingebaut hast, lässt der andere den Text stillschweigend durch.
  ```bash
  N=$(grep -oE '—|–|―' DREAM.md | wc -l | tr -d ' '); echo "dash=$N"
  [ "$N" = "0" ] || { echo "STOP: em dash in DREAM.md, fix it before you close the file"; }
  ```
  Korrigiere die Datei mit Python (` — ` -> ` -- `, danach jeden verbleibenden langen Strich -> `--`), LIES sie danach ZURÜCK und führe den grep erneut aus.
- **UND DAS GATE HAT SICH WIEDERHOLT, WEIL DAS SCHREIBEN AUF DIE PLATTE ES NICHT SCHARF SCHALTET (2026-08-11, dieselben sechs Gedankenstriche)**: Am 08-08 kam das Gate oben hierher, auf die PLATTE, aber die laufende Runde bekommt den REGISTRIERTEN Prompt, und der enthält es nicht. Gemessen: auf der Platte 9142 Bytes und ein Treffer für `GONDOLATJEL-KAPU`, in `/api/schedules` 8147 Bytes und NULL. Das Gate ist also seit dem Schreiben kein einziges Mal gelaufen, und die DREAM.md vom 08-11 ist trotzdem mit sechs Gedankenstrichen entstanden. **Die Lehre betrifft nicht den Gedankenstrich: Jede hier hineingeschriebene Stolperfalle einer geplanten Aufgabe EXISTIERT NICHT, solange der registrierte Prompt nichts davon weiß** (`project_scheduled_task_rules`: die Datei ist nicht die Registrierung). Der Lauf darf das Gate also NICHT nur von hier erwarten: Führe es vor dem Schließen der `DREAM.md` aus, auch wenn es nicht in dem Prompt steht, den du bekommen hast. Das Synchronisieren muss auf dem richtigen Weg erfolgen (auf der Platte steht ein Platzhalter `{{BOT_NAME}}`, im registrierten Prompt ist der Name fest eingebrannt, eine rohe Kopie würde ihn also kaputt machen); der offene Punkt steht auf der Karte `TASKSYNC811`.
- Schreib zum Abschluss ans Ende der DREAM.md: `*{{BOT_NAME}}, 02:XX -- now I go to sleep too.*`
