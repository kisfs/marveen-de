---
name: intel-collector
description: Proaktiver Informationssammler -- sammelt stündlich zu den Themen, die du beobachtest, die Ergebnisse gehen in die Intel-Registry (store/intel.db). Das tägliche Briefing (intel-napi-brief) wird daraus erstellt.
---

# Proaktiver Informationssammler -- stündlicher Sammelzyklus

> ⚠️ VORLAGE: wird standardmäßig DEAKTIVIERT ausgeliefert (task-config.json: `"enabled": false`).
> Bevor du sie aktivierst, ersetze die BEREICH-Blöcke unten durch DEINE EIGENEN
> Beobachtungsthemen. Der Abschnitt "ENDE DES LAUFS" (Registry-Schreiben) ist ein fester Teil des Systems;
> entferne ihn nicht -- er speist das tägliche Briefing.

Ziel: die angegebenen Bereiche durchsuchen und JEDEN relevanten Fund in die
Registry schreiben. NUR dann eine Telegram-Nachricht an den Inhaber ({{OWNER_NAME}}) senden,
wenn es ein Ereignis auf Alarmstufe gibt (ein von dir festgelegter Schwellenwert wird überschritten, eine dringende
Frist). Andernfalls still laufen: Registry + Tagesprotokoll.

## BEREICH 1 -- [ERSETZEN: z. B. Branchennews / Wettbewerber]

1. WebSearch-Abfragen (2-4 Stück, auf dein Thema zugeschnitten):
   - "[SCHLÜSSELWORT 1] 2026" site:[VERTRAUENSWÜRDIGE QUELLE]
   - "[NAME DES WETTBEWERBERS]" (neueste Nachrichten)

2. Kurze Sichtung für jeden Fund: enthält er Zahlen, eine Ankündigung
   oder eine Frist, die den Inhaber betrifft? Wenn ein lokales LLM verfügbar ist (Ollama MCP), kannst
   du ihm die Vorfilterung im YES/NO-Format überlassen -- das spart Tokens.

3. Verarbeite nur die relevanten Datensätze. Wenn einer deinen eigenen Schwellenwert überschreitet
   (z. B. >X% Preisbewegung) -> Telegram-Benachrichtigung.

## BEREICH 2 -- [ERSETZEN: z. B. Wechselkurse / Marktdaten]

1. WebFetch [OFFIZIELLE QUELL-URL, z. B. Wechselkursseite der Zentralbank]
   Beispiel für einen Band-Auslöser: liegt der Wert außerhalb des Bands [UNTEN]..[OBEN] -> SOFORT Telegram.

2. Seltenere Prüfungen nur zu festen Zeiten (z. B. nur um 09:00, nur montags, nur am
   1. des Monats): so bleibt der stündliche Lauf günstig. Prüf als ersten Schritt die genaue Uhrzeit
   mit dem Bash-Befehl `date`.

## BEREICH 3 -- [ERSETZEN: z. B. Gesetzgebung / Förderaufrufe / Fristen -- oder lösch ihn]

1. WebFetch [QUELL-URL]
   Sichtung: gibt es eine neue Runde / eine neue Frist? Wenn JA -> Telegram.

## ENDE DES LAUFS (fester Teil -- er speist das tägliche Briefing)

1. REGISTRY-SCHREIBEN (Pflicht): schreib mit der CLI JEDEN relevanten Fund in die
   known_facts_registry:
   ```
   python3 {{INSTALL_DIR}}/scripts/intel_db.py add-fact \
     --title "SHORT TITLE" --domain <your-domain-slug> \
     --source "URL or source name" --tier <1|2|3> \
     --content "The gist of the fact, with numbers" --priority <0.0-1.0>
   ```
   - Übergib KEINE --id: die CLI erzeugt eine deterministische id (domain-YYYYMMDD-hash8),
     sodass ein wiederholter stündlicher Fund zu einem Update wird, nicht zu einem Duplikat.
   - Ausgabe "DUPLICATE content already in registry" = ein bereits bekannter Fakt; das ist in Ordnung, mach weiter.
   - Faustregel für die Priorität: Auslöser auf Alarmstufe = 0.9; Zahlen oder
     Frist = 0.7; sonstiges Relevantes = 0.5. Quelle der Stufe 1: +0.1, Stufe 3: -0.1
     (begrenzt auf 0..1).
   - Wenn sich ein FRÜHERER Fakt weiterentwickelt hat (dasselbe Thema mit einer neuen Zahl), überschreib ihn mit
     derselben --id und --status evolving.
2. Neue Richtung, die es zu verfolgen gilt (noch kein Fakt, aber beobachtenswert): add-watch:
   ```
   python3 {{INSTALL_DIR}}/scripts/intel_db.py add-watch \
     --title "WHAT" --domain <domain> --direction "WHERE it may move" --notes "WHY"
   ```
3. POST /api/daily-log (agent_id: {{MAIN_AGENT_ID}}) -- was gelaufen ist, wie viele Fakten
   in die Registry gegangen sind, Status.
4. Wenn es keinen Alarm gibt: bleib still (das Registry-Schreiben ist KEIN Alarm, darüber geht kein Telegram raus).
5. Wenn es einen Alarm gibt: Telegram an den Inhaber, kurz und handlungsorientiert.
