---
name: intel-daily-brief
description: Proaktiver Informationssammler -- tägliches Briefing um 07:00 aus der Intel-Registry (store/intel.db). Das Gegenstück zu intel-collector; aktiviere beide zusammen.
---

# Proaktiver Informationssammler -- tägliches Briefing

> ⚠️ VORLAGE: wird standardmäßig DEAKTIVIERT ausgeliefert (task-config.json: `"enabled": false`).
> Aktiviere sie zusammen mit der Aufgabe intel-collector -- das Briefing entsteht aus der
> Registry, die der Collector füllt.

## Daten laden

Führe aus: `python3 {{INSTALL_DIR}}/scripts/intel_db.py --dump`
(JSON: registry der letzten 14 Tage + watchlist + active_focus.)

## Prioritäts-Score (berechnet Claude, nicht der Collector)

Für jeden Registry-Eintrag: Relevanz 40% + Dringlichkeit 25% + Auswirkung auf den Inhaber
20% + Verlässlichkeit (Quellenstufe) 15%. Einen Eintrag mit geringer Konfidenz erwähnst du höchstens
in der Watchlist; in den Hauptteil des Briefings kommt er nicht.

## Briefing-Format (Telegram, MarkdownV2)

```
📊 Today's state: Calm / Worth watching / Tense / Critical
⭐ Top 3 decision signals today: 1. ... 2. ... 3. ...

🟦 [DOMAIN NAME]
• What happened: [1 sentence, source + tier]
  → Why it matters: [...] → Impact: 🔴/🟠/🟢
  → What you can do: [action or "just watch it"]

🔍 Left out: X repeats · Y weak sources
👁 Watchlist: [...] 🎯 Active focus: [...]
```

Leerer Themenbereich: Lass ihn ganz weg; schreib keine Zeilen wie "keine Bewegung".

## Versand

Per Telegram an den Inhaber ({{OWNER_NAME}}) mit dem reply-Tool, im MarkdownV2-Format.
Diese Zeichen müssen escaped werden: . - ( ) + = ! { } [ ] | ~ > #

## Wenn die Registry leer ist

Sende: "📊 Morgen-Briefing: Die Datensammlung wird noch initialisiert. Der stündliche
Zyklus füllt die Registry heute." Wenn sie seit 2+ Tagen leer ist, melde, dass die
Aufgabe intel-collector wahrscheinlich nicht läuft oder nicht in die Registry schreibt.
