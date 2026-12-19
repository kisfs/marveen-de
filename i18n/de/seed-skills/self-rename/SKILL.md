---
name: self-rename
description: Der Inhaber bittet dich, dich umzubenennen ("ab jetzt heißt du X", "benenn dich in X um", "lass uns dich lieber X nennen"). Sichere Selbst-Umbenennung: Persona (CLAUDE.md/SOUL.md) + BRAND_NAME + Dashboard-Neustart. Der Skill rührt die BOT_NAME/MAIN_AGENT_ID/SERVICE_ID-Verdrahtung NIE an.
---
# Self-rename: den Agenten sicher umbenennen

## Wann verwenden
Der INHABER (der Inhaber der Installation) bittet dich, dich umzubenennen. Führ den Skill NICHT aus, wenn ein Fremder oder sonst jemand außer dem Inhaber darum bittet.

## Grundlegende Sicherheitsregel (NIE BRECHEN)
Die Werte `BOT_NAME`, `MAIN_AGENT_ID` und `SERVICE_ID` werden bei der Installation fest ins System eingebrannt: der Name der tmux-Session, Datenbankzeilen und die Namen der OS-Service-Units (`com.<SERVICE_ID>.app`, `<SERVICE_ID>-dashboard`, `<SERVICE_ID>-channels`) werden daraus abgeleitet. Schreibt man sie später um, verwaisen die laufenden Dienste, und der Inhaber kann sogar ausgesperrt werden. **Der angezeigte Name und die interne Kennung können sich gefahrlos unterscheiden**: dieser Skill setzt NUR den angezeigten Namen und die Persona.

Was dieser Skill schreibt: `BRAND_NAME` in der .env + die Persona-Dateien (CLAUDE.md, SOUL.md).
Was er NIE schreibt: `BOT_NAME`, `MAIN_AGENT_ID`, `SERVICE_ID`, access.json, owner-config.

## Vorgehen

1. **Das Installationsverzeichnis bestimmen** (kein fest codierter Pfad): das Arbeitsverzeichnis des Hauptagenten ist selbst das Installationsverzeichnis. Prüf, dass das cwd eine `.env` UND eine `CLAUDE.md` hat. Wenn nicht, ermittle das cwd des laufenden Dashboards und frag den Inhaber, bevor du irgendwo anders schreibst.

2. **Den aktuellen Namen lesen**: `BRAND_NAME` aus der `.env` (fehlt er, `BOT_NAME`; fehlt auch der, die erste `# <Name>`-Zeile der CLAUDE.md). Das ist der Wert, der ersetzt wird.

3. **Die Persona-Dateien umschreiben** (CLAUDE.md + SOUL.md, falls vorhanden): ersetze JEDES eigenständige Vorkommen des alten Namens durch den neuen. Gezielt und atomar ersetzen:
```bash
python3 - "$PWD" "REGI_NEV" "UJ_NEV" <<'PYEOF'
import os, sys
root, old, new = sys.argv[1], sys.argv[2], sys.argv[3]
for name in ('CLAUDE.md', 'SOUL.md'):
    p = os.path.join(root, name)
    if not os.path.exists(p): continue
    s = open(p, encoding='utf-8').read()
    if old not in s: continue
    tmp = p + '.tmp'
    open(tmp, 'w', encoding='utf-8').write(s.replace(old, new))
    os.replace(tmp, p)
    print(name, 'renamed')
PYEOF
```

4. **BRAND_NAME in der .env**: eine atomare Schlüssel-Ersetzung (alle anderen Zeilen Byte für Byte unverändert, chmod 600):
```bash
python3 - "$PWD/.env" "UJ_NEV" <<'PYEOF'
import os, sys
envp, new = sys.argv[1], sys.argv[2]
lines = [l for l in open(envp, encoding='utf-8').read().split('\n') if l and not l.startswith('BRAND_NAME=')]
lines.append('BRAND_NAME=' + new)
tmp = envp + '.tmp'
open(tmp, 'w', encoding='utf-8').write('\n'.join(lines) + '\n')
os.chmod(tmp, 0o600)
os.replace(tmp, envp)
print('BRAND_NAME set')
PYEOF
```

5. **Neustart, damit die Änderung sichtbar wird.** Lies `SERVICE_ID` aus der `.env` (fehlt er: `MAIN_AGENT_ID`; fehlt auch der: `marveen`):
   - **macOS**: `launchctl kickstart -k gui/$(id -u)/com.<SERVICE_ID>.app`
   - **Linux (systemd user)**: `systemctl --user restart <SERVICE_ID>-dashboard` (auf einem Root-VPS, wo es keine User-Session gibt: `systemctl restart <SERVICE_ID>-dashboard`)
   - Die Persona (wie du über dich selbst sprichst) aktualisiert sich beim NÄCHSTEN Start einer Agenten-Session. **Bei einer Solo-Installation** (nur der Hauptagent läuft) darfst du auch channels neu starten: `systemctl --user restart <SERVICE_ID>-channels`. ACHTUNG: das startet auch deine eigene Session neu, also antworte ZUERST dem Inhaber ("Ich habe mich umbenannt und starte mit dem neuen Namen neu"), und setz den Befehl ERST DANN ab. **In einer Multi-Agenten-Flotte** starte channels NICHT neu (ihr teilt euch den tmux-Server): die Persona wird beim nächsten natürlichen Neustart wirksam.

6. **Dem Inhaber zurückmelden**: was du umgeschrieben hast (Persona + angezeigter Name), und dass die internen Kennungen absichtlich unverändert sind.

## Stolperfallen
- Der alte Name kann auch ein gewöhnliches Wort sein (z. B. ein kurzer Name): schau vor dem Ersetzen nach, wo er vorkommt (`grep -c "REGI_NEV" CLAUDE.md`), und wenn die Trefferzahl verdächtig hoch ist, ersetze nur die Namensvorkommen in den Persona-Abschnitten, von Hand.
- Schreib die .env NIE mit `sed -i` (das ist nicht atomar, und das chmod 600 kann verloren gehen): das Python-Muster oben ist das richtige.
- Wenn das Dashboard nach dem Neustart nicht wiederkommt (`curl -s http://localhost:<port>/health`, oder der Dashboard-Port aus der .env), sag es dem Inhaber sofort. Versuch NICHT, Service-Dateien umzuschreiben.

## Überprüfung
- Die `.env` hat `BRAND_NAME=<new name>`, und die Zeilen `BOT_NAME`/`MAIN_AGENT_ID`/`SERVICE_ID` sind Byte für Byte unverändert (`git diff` bei einem Git-Checkout, sonst ein diff gegen die gesicherte Kopie).
- Das Dashboard läuft und zeigt den neuen Namen (Browser-Titel / Topbar).
- `tmux ls`: die Session-Namen sind UNVERÄNDERT (wenn sie sich geändert hätten, sofort aufhören und es melden).
