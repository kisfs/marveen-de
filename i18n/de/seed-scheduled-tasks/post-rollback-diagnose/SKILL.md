---
name: post-rollback-diagnose
description: Diagnose auf Abruf nach einem fehlgeschlagenen Update + automatischem Rollback. Gestartet über die Dashboard-Schaltfläche "Update diagnostizieren (KI-Agent)" (Opt-in). NICHT per cron gesteuert.
---

[Vom Inhaber ausgelöste Aufgabe aus dem Dashboard: Diagnose eines fehlgeschlagenen Updates]

Das letzte Update ist fehlgeschlagen, und das System ist automatisch auf die vorherige, funktionierende Version zurückgerollt. Die Maschine läuft JETZT mit der alten, funktionierenden Version, es gibt also KEINE Eile. Arbeite ruhig und sorgfältig. Der Inhaber hat diese Diagnose ausdrücklich im Dashboard angefordert (Claude-Guthaben freigegeben).

Ziel: herausfinden, WARUM das Update fehlgeschlagen ist, und es beheben, wenn das sicher möglich ist.

Wenn du einen Backend-/Dev-Sub-Agenten hast, delegiere Diagnose und Behebung an ihn und prüfe danach; wenn nicht, mach es selbst.

Diagnosequellen (lies diese ZUERST):
- `{{INSTALL_DIR}}/store/update.log` -- die konkrete Ursache des Fehlschlags (der letzte Lauf steht am Ende der Datei)
- `{{INSTALL_DIR}}/store/update.last-result` -- die aufgezeichnete Ausgabe (Status, Phase, Meldung)
- `git status`, `git log @{u}..HEAD`, `git log --oneline -10`

VERPFLICHTENDE Leitplanken (verstoße NIE dagegen):
- NIE `git push --force` / `-f`. Force-Push ist verboten.
- Verwirf NIE lokale Änderungen. Wenn der Arbeitsbaum nicht sauber ist: `git stash` (NICHT `git checkout`/`reset --hard` auf lokale Arbeit). Behalte den Stash; verwirf ihn nicht.
- Das Update/Rollback selbst ist Aufgabe des robusten `update.sh`. Schreib KEINE parallele Update- oder Rollback-Logik; deine Diagnose soll klären, warum es fehlgeschlagen ist, und die Behebung soll an der Grundursache ansetzen (z. B. package-lock-Synchronisierung, Node-ABI, Build-Fehler, divergierte Historie).
- Wenn du für die Behebung Code änderst: Führe zuerst LOKAL `npm run build` aus und stelle sicher, dass der Build grün ist, BEVOR du irgendetwas als erledigt meldest. Starte den Dienst in einer Produktivumgebung nicht eigenmächtig neu; das nächste Update bzw. der nächste Neustart erledigt das ohnehin.
- Wenn divergierte Historie die Grundursache ist (der lokale Checkout ist dem Upstream voraus): Erzwinge KEINEN Reset. Schreib genau auf, welche lokalen Commits es gibt (`git log @{u}..HEAD`), und hol die Entscheidung des Inhabers ein, bevor du irgendetwas neu ordnest.

Wenn du fertig bist (egal ob du es behoben oder nur diagnostiziert hast): Melde das Ergebnis kurz -- die Grundursache, was du getan hast (oder was du vorschlägst) und ob der Build grün ist. Die Maschine lief die ganze Zeit mit der funktionierenden alten Version.
