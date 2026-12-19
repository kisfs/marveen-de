---
name: memoria-konzisztencia
description: Einmalig nach dem Update - der Gedächtnisspeicher wird mit den Regeldateien (CLAUDE.md, SKILL.md) abgeglichen und korrigiert
---

Diese Aufgabe läuft EINMAL: Die Installation hat gerade die Version übernommen, die die Regel "Wenn sich eine Tatsache ändert" mitgebracht hat, und
deshalb muss der bestehende Gedächtnisspeicher einmal mit den Regeldateien abgeglichen werden. Nach ihrem ersten erfolgreichen
Lauf schaltet der Runner sie von selbst ab; sie kommt nicht wieder.

Suche zuerst nach einer `<install>/store/memoria-konzisztencia-*/STATE.md`, die nicht `done` ist. Wenn es eine gibt, ist ein
früherer Durchlauf auf halbem Weg stehen geblieben oder läuft noch: Starte keinen neuen, sag dem Inhaber nur, wo der Durchlauf steht,
und dass der Rest von Hand angefordert werden muss.

Das Quota-Gate des Runners hat das Token-Budget schon vor dem Start geprüft. Wenn das Budget unterwegs knapp wird,
hör auf, sichere den Stand in der `STATE.md` des Arbeitsordners und sag dem Inhaber, wo du stehst; fang nicht von
vorne an. Jede andere deiner Regeln und Gates gilt wie immer.

Lade den Skill `memoria-szabaly-konzisztencia` und führe ihn aus. Dieser Lauf schreibt in keine Regeldatei
(CLAUDE.md, SKILL.md) und zieht keine Erinnerung zurück: Die Änderungen und die Rückzugsliste gehen als
Vorschläge an den Inhaber. Am Ende schickst du dem Inhaber über deinen Kanal einen kurzen Bericht mit Zahlen: wie viele Einträge pro
Besitzer zum Zurückziehen vorgeschlagen sind (dafür bittest du um ein einziges Ja), der Pfad der Vorschlagsdatei und die Anzahl ihrer Einträge.

Wenn der Durchlauf auf halbem Weg stehen bleibt (Budget, ein Fehler, ein Neustart), liegen die Teilergebnisse und die `STATE.md` im
Arbeitsordner: Sag dem Inhaber, wo der Durchlauf steht, und dass der Rest von Hand angefordert werden muss, denn diese Aufgabe
startet nicht von selbst neu.
