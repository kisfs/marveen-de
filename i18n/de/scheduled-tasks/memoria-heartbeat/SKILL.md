---
name: memoria-heartbeat
description: Geht in jeder Runde durch, was SEIT DER VORIGEN RUNDE passiert ist, speichert das Wichtige und erzeugt Skills, wenn es komplexe Arbeit gab
---

## 0. ZUERST: Wartet eine Telegram-Nachricht?

**Bevor du irgendetwas tust**, sieh dir die Eingabe der Session an: Wenn im Kontext ein Block steht, der mit `<channel source=` beginnt (der Inhaber hat also etwas über einen Kanal geschickt: Telegram, Slack usw.), **antworte sofort darauf**: Die Heartbeat-Logik (A/B/C, Schweigen) gilt NICHT für direkte Nachrichten des Inhabers. Nach der Antwort machst du mit dem Heartbeat weiter.

---

Geh durch, was **seit der vorigen Gedächtnis-Runde** passiert ist. Tu zwei Dinge:

> **DAS FENSTER IST "SEIT DER VORIGEN RUNDE", KEINE FESTE MINUTENZAHL: GEMESSEN 2026-08-22, ERNEUT GEMESSEN 2026-08-27.**
> Früher stand im Text eine feste Minutenzahl, und diese feste Zahl ist ZWEIMAL veraltet. Deshalb steht keine
> Zahl mehr darin: **Eine feste Minutenzahl veraltet zusammen mit dem eingestellten Takt, "seit der vorigen Runde" nicht.**
>
> **WAS ICH AM 2026-08-27 GEMESSEN HABE, falls jemand die Zahl noch interessiert (und baue nicht darauf):**
> In der `task-config.json` steht `*/15 * * * *`, aber wegen `skipIfBusy: true` beträgt der Takt, der BEI MIR
> ANKOMMT, **30 Minuten**. Die `task_runs` wechseln sich perfekt ab: :00 übersprungen, :15 ausgelöst, :30 übersprungen,
> :45 ausgelöst; in 24 Stunden 43 ausgelöst / 53 übersprungen, und 17 aufeinanderfolgende Abstände zwischen ausgelösten Läufen betragen genau 1800-1803 s.
> Die Slots :00 und :30 kollidieren regelmäßig mit dem stündlichen Heartbeat-Digest und mit den Drain-Runden.
> Der EINGESTELLTE (15) und der GELIEFERTE (30) Takt sind also zwei getrennte Zahlen, und die Korrektur vom 2026-08-22
> "der Takt ist 15 Minuten" hat den eingestellten gemessen, nicht den, der hier ankommt.
> **Eine wissenswerte Folge:** Diese Runde läuft nie um :00 und um :30, also kommt das, was zur
> vollen Stunde passiert ist, in der nächsten Runde (:15 oder :45) dran. Das ist kein Fehler, nur eine Phasenverschiebung.
> **WENN DU TROTZDEM EINE ÜBERSCHNEIDUNG SIEHST:** Der Maßstab ist nicht die Zeit, sondern ob *du es schon abgeschlossen hast*. Wenn du
> zu einer Arbeit in der vorigen Runde schon eine Erinnerung geschrieben oder einen Skill gepatcht hast, ist sie ERLEDIGT: Schreib sie nicht noch einmal mit anderen Worten.

## 1. Gedächtnis speichern

Wenn es eine wichtige Entscheidung, Vorliebe, Lehre oder irgendetwas gab, das später nützlich sein wird, speichere es:

```bash
curl -s -X POST http://localhost:{{WEB_PORT}}/api/memories \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $(cat {{INSTALL_DIR}}/store/.dashboard-token)" \
  -d '{"agent_id":"SAJAT_NEVED","content":"...","category":"warm","keywords":"..."}'
```

Mögliche Werte für `category`: `hot` (aktiv), `warm` (Vorliebe/Konfiguration), `cold` (Lehre), `shared` (auch für einen anderen Agenten).
Die `agent_id` findest du in der CLAUDE.md oder im Namen des Arbeitsordners.

## 2. Skill-Reflexion (PFLICHT, wenn es komplexe Arbeit gab)

Entscheide zuerst mit den 3 Fragen unten:

- **A**: Gab es SEIT DER VORIGEN RUNDE eine komplexe Aufgabe mit mindestens 5 Tool-Aufrufen? (Was schon in der vorigen Runde abgeschlossen wurde, zählt NICHT: siehe den Hinweis zum Fenster oben.)
- **B**: Gab es einen Fehler → Wiederherstellung (Versuch → Fehlschlag → ein anderer Weg), der in den Abschnitt Stolperfallen (Pitfalls) eines bestehenden Skills gehört?
- **C**: Gab es eine Korrektur durch den Inhaber ("nicht so", "nicht das", "anders"), die eine Skill-Korrektur braucht?

**Wenn A oder B oder C JA ist: Eine Skill-Aktion ist PFLICHT, sie darf nicht ausgelassen werden.**

Schritte:
1. Suche einen bestehenden Skill im globalen und im agentenspezifischen Index:
   - Global: `~/.claude/skills/.skill-index.md` (Textsuche)
   - Agentenspezifisch (falls vorhanden): `./.claude/skills/.skill-index.md` in deinem Arbeitsordner (Textsuche)
   - Der agentenspezifische Index enthält beide Ebenen; wenn es ihn gibt, reicht es also, ihn anzusehen.
2. Wenn es einen passenden Skill gibt: PATCH (nur den geänderten Teil ersetzen, nicht die ganze Datei).
   - Bevorzugt den Abschnitt `## Pitfalls`, wenn es einen Fehler/eine Wiederherstellung gab.
   - Den Abschnitt `## Procedure`, wenn sich der Ablauf geändert hat.
   - Wenn der passende Skill GLOBAL ist (unter `~/.claude/skills/`) oder du der Hauptagent bist (jeder Agent sieht auch den Ordner `.claude/skills` im Projekt-Root), korrigiere ihn nicht an Ort und Stelle: Schick den vollständigen korrigierten Text als Vorschlag (`POST /api/skills/propose`, siehe Punkt 3).
3. Wenn es KEINEN passenden Skill gibt: Leg einen neuen an. Als Hauptagent darfst du mit diesem Block NICHTS anlegen, und ein Skill, der für jeden Agenten gedacht ist, darf ebenfalls NICHT damit angelegt werden
   (das Arbeitsverzeichnis des Hauptagenten ist der Projekt-Root, und jeder Agent sieht dessen Ordner `.claude/skills`):
   Schick ihn über den Vorschlagsweg, der nach dem Block beschrieben ist.
   ```bash
   mkdir -p .claude/skills/<NEV>
   cat > .claude/skills/<NEV>/SKILL.md <<EOF
   ---
   name: <NEV>
   description: When to use it, what it does (1-2 sentences). A concrete trigger.
   ---
   # <Title>

   ## When to use
   ...

   ## Procedure
   1. ...

   ## Pitfalls
   - ...

   ## Verification
   - ...
   EOF
   ```
   Das ist DEIN EIGENER Ordner (der `.claude/skills` deines Arbeitsverzeichnisses). Wenn der Skill für jeden Agenten gedacht ist, schreib ihn nicht in `~/.claude/skills/`: Schick die vollständige SKILL.md an den Endpunkt `POST /api/skills/propose` (`{"name": ..., "skill_md": ..., "reason": ...}`, mit dem Dashboard-Token), dann wartet er in Quarantäne, bis der Inhaber ihn freigibt. Der Hauptagent schickt ihn immer auf diesem Weg.
4. Linter auf den betroffenen Skill anwenden (PFLICHT, nach der Skill-Aktion):
   ```bash
   node {{INSTALL_DIR}}/scripts/skill-lint.mjs .claude/skills/<NEV>     # for a proposal, on the draft: .claude/skill-javaslat
   ```
   Wenn er einen Fehler meldet (der Exit-Code ist nicht 0): Korrigiere die gemeldete Stelle und führe ihn erneut aus, bis er nichts mehr meldet. Die Regeln (Anthropic, Skill authoring best practices): Der Body der SKILL.md hat höchstens 500 Zeilen; eine `references/`-Datei mit mehr als 100 Zeilen hat oben ein Inhaltsverzeichnis; die SKILL.md verweist direkt auf jede Hilfsdatei; die Links in der SKILL.md zeigen auf existierende Dateien. Der Linter meldet nur; einen aus externer Quelle installierten Skill schreibst du nicht um.
5. Index neu erzeugen (beide Ebenen):
   ```bash
   bash {{INSTALL_DIR}}/scripts/skill-index.sh          # refresh the global index
   bash {{INSTALL_DIR}}/scripts/skill-index.sh "$(pwd)" # refresh the agent-specific merged index
   ```

**Wenn du die Skill-Aktion ausgelassen hast, obwohl eines von A/B/C JA war:** Du musst eine Spur im Gedächtnis der Stufe `hot` hinterlassen, damit wir später sehen, warum. Lass sie nicht stillschweigend aus.

**Der Schlüssel des Eintrags ist der BEFUND, nicht die Runde.** Suche zuerst nach einer bestehenden `skip-skill:`-Zeile für DENSELBEN Befund:
- wenn es eine gibt: **aktualisiere** diese (Zähler + letztes Datum), schreib KEINE neue;
- schreib nur dann eine neue Zeile, wenn dieser Befund noch gar nicht vorkommt.

Ein offener Befund bleibt eine Zeile, egal wie viele Runden ihn sehen. (Gemessen 2026-09-13: Der Schlüssel war die Runde, nicht der Befund, also hat jede Runde dasselbe noch einmal geschrieben: 35 skip-skill-Zeilen, 64 % des Gedächtnisses der Stufe heiß, für einen einzigen geschlossenen Kanal.)

## 3. Schweigen

**AUSNAHME: Wenn der Inhaber über einen Kanal eine Nachricht geschickt hat (ein Block im Kontext, der mit `<channel source=` beginnt), antworte immer darauf: Die Regel des stillen Heartbeats gilt dafür NICHT.**

Wenn es KEINE komplexe Aufgabe / keinen Fehler / keine Korrektur gibt (A=B=C=NEIN), UND keine Telegram-Nachricht wartet, UND es seit der vorigen Runde keine neue Information gibt:
- Speichere nicht unnötig Erinnerungen
- Erzeuge keinen Skill
- Schick keine Nachricht in den Kanal
- Schweig: Beende die Runde einfach, ohne jede Aktion.

**KRITISCH (Stabilität im unbeaufsichtigten Betrieb):** Tippe NIE etwas in das Eingabefeld (die Prompt-Zeile `❯`) und lass dort nie geparkten, nicht abgeschickten Text stehen, nicht einmal die Worte "silent heartbeat". Wenn du die stille Runde kennzeichnen willst, darf das NUR in deinem normalen Antworttext (Transkript) stehen, mit EINER kurzen Zeile, und dann muss deine Runde sofort enden. Geparkter Eingabetext blockiert die Zustellung der nächsten Nachricht (der Router sieht die Session als `busy`) -> der Kanal VERSTUMMT, unbeaufsichtigt.

## 4. ABSCHLUSSSTEMPEL (PFLICHT, der LETZTE Schritt der Runde, auch in einer stillen Runde)

**GEMESSENE LÜCKE (2026-08-23): Diese Runde hatte früher KEINE Abschlussspur.** Von außen ließ sich
nicht unterscheiden, ob die Runde GELAUFEN und still war oder gar nicht bis zu ihrem Ende kam:
eine "stille Runde" zu behaupten, wenn sie sich nicht beweisen lässt, ist genau die Fehlerklasse "falsche Null".

Also am ENDE der Runde, in jedem Zweig (auch in einer stillen Runde), eine einzige Zeile:

```bash
python3 -c "import json,time; json.dump({'last_run_at': int(time.time()), 'outcome': 'OUTCOME'}, open('{{INSTALL_DIR}}/store/memoria-heartbeat-state.json','w'))"
```

Der Wert von `OUTCOME`: `silent` (stille Runde), `memory` (Erinnerung gespeichert), `skill` (es gab eine Skill-Aktion),
`both`. Der Stempel ist etwas wert, weil er AUSNAHMSLOS geschrieben wird: Eine ausgelassene stille Runde
sieht in der nächsten Messung wie ein fehlender Lauf aus.
