---
name: idle-agent-round
description: Alle 5 Minuten, aber ein Modell-Durchgang nur, wenn sich etwas geändert hat - gib einem Sub-Agenten, dem die Arbeit ausgegangen ist, das nächste Arbeitspaket
---

# Runde für Agenten im Leerlauf

Optional und standardmäßig deaktiviert: Schalte sie in der Zeitplan-Ansicht des Dashboards ein.

## Was bei dir ankommt

Der preCheck (`{{INSTALL_DIR}}/scripts/prechecks/idle-agent-precheck.sh`) hat bereits gemessen, ohne Modellkosten.
Diesen Durchgang bekommst du nur, wenn mindestens ein Sub-Agent im Leerlauf ist (kein `assistant`-Eintrag in seinem neuesten Transkript seit
25+ Minuten) oder nicht gemessen werden konnte, die letzte Runde mindestens 10 Minuten zurückliegt und sich die Lage (Menge der Agenten im Leerlauf,
offene Karten der Agenten im Leerlauf) von der letzten Runde unterscheidet, die du bekommen hast, oder diese Runde über 2 Stunden alt ist.
Ein Agent, dessen Pane einen arbeitenden Durchgang oder einen laufenden Hintergrund-Sub-Agenten zeigt, ist bereits ausgenommen.

Der `[Pre-check]`-Block listet die Agenten mit ihren Leerlaufminuten. Miss die Leerlaufzeit nicht erneut, schau dir aber das
Pane des Agenten an, bevor du Arbeit verteilst: Eine Hintergrund-Shell oder ein Monitor fließt nicht in die Messung ein, und ein Agent,
der darauf wartet, sieht aus, als wäre er im Leerlauf. Eine Zeile "not measurable" bedeutet NICHT, dass niemand im Leerlauf ist: Schau dir diese Agenten von Hand an.
Derselbe Messfehler wird dir einmal alle 2 Stunden gemeldet; wenn die Messung wieder funktioniert, bekommst du eine
Zeile "measurable again".

## Was zu tun ist

Entscheide für jeden Agenten im Leerlauf, ob er neue Arbeit bekommt, und wenn ja, schick ihm eine konkrete Aufgabe in einer
Agenten-Nachricht (auf seiner eigenen Karte, mit einer Frist und mit der Angabe, wohin das Ergebnis geht).

**Verteilregel (schreib sie für deine Flotte um):**
1. Die nächste eigene offene Karte des Agenten, die nicht auf jemand anderen wartet.
2. Sonst nichts: Ein Agent darf im Leerlauf bleiben. Erfinde keine Arbeit, und schreib dem Inhaber nur, wenn eine Entscheidung bei ihm liegt.

## Einen Agenten parken

Ein Agent, der auf Input von außen wartet (eine Antwort, eine Anmeldung, ein Review), soll nicht als Agent im Leerlauf zählen. Parke ihn für eine Anzahl
von Minuten (`--minutes 0` hebt das Parken auf):

```bash
python3 {{INSTALL_DIR}}/scripts/prechecks/idle_agent_precheck.py --park AGENT_NAME --minutes 240
```

Der Befehl schreibt `{{INSTALL_DIR}}/store/precheck/idle-agent-round.parked.json` in einem Schritt (eine temporäre Datei, dann ein
Umbenennen), sodass die Prüfung nie eine halb geschriebene Liste liest. Ein Eintrag, dessen Zeit abgelaufen ist, wird ignoriert; der Agent
zählt wieder.

## Einstellungen

`{{INSTALL_DIR}}/store/precheck/idle-agent-round.config.json`, jeder Schlüssel optional:
`{"idleMinutes": 25, "cooldownMinutes": 10, "fingerprintWindowMinutes": 120}`.
