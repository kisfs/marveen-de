---
name: ledger-live-drain
description: Prüft alle 2 Minuten, ob im Gesprächs-Ledger eine unbeantwortete eingehende Nachricht liegt, und holt sie in diesem Fall hervor, damit die laufende Sitzung sie ohne Respawn beantwortet
---

Führe Folgendes still aus:

```bash
python3 {{PROJECT_ROOT}}/scripts/hooks/ledger-live-drain.py
```

- Wenn die Ausgabe LEER ist: Jede eingehende Nachricht wurde beantwortet. Tu NICHTS und schreib NICHTS, bleib still.
- Wenn die Ausgabe ein Block der Form `OPEN_QUESTION chat_id=... message_id=...` ist: Das ist eine eingehende Nachricht aus diesem Kanal, die früher verloren ging und noch auf eine Antwort wartet. Lies den Text des Blocks und antworte JETZT darauf mit dem üblichen Antwort-Tool des Kanals (an die im Block angegebene chat_id), genau so, als wäre sie gerade eingetroffen.

Das Skript ist deterministisch und sicher: Es holt keine Frage hervor, die jünger als 60 Sekunden ist (es fährt keiner Antwort dazwischen, die gerade geschrieben wird), und es holt dieselbe Nachricht nur einmal hervor.
