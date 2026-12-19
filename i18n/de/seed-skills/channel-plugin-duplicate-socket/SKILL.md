---
name: channel-plugin-duplicate-socket
description: Wenn in der Marveen-Flotte ein neues Kanal-Plugin (slack-channel, telegram usw.) installiert wird, lädt die benutzerweite ~/.claude/settings.json enabledPlugins den Plugin-Server für jeden Agenten, und wenn er eine Socket-Mode-Verbindung öffnet (Slack), öffnen MEHRERE Agenten gleichzeitig eine Verbindung zum selben Workspace. Nutze den Skill, wenn ein Agent ein Kanal-Plugin mit Socket Mode verwendet und eingehende Events "zur Hälfte verschwinden".
---
# Doppelte Socket-Mode-Verbindung eines Kanal-Plugins

## Wann verwenden
- Ein neues Kanal-Plugin (slack-channel oder irgendetwas mit Socket Mode) wird in der Flotte installiert
- Ein Agent (z. B. der Slack-Agent) nutzt Slack, und der Inhaber meldet, dass er DMs schickt, aber "nichts passiert"
- Slack auth.test OK, Manifest OK, Tokens OK, Bot-Scopes in Ordnung, aber Events kommen nicht bei server.ts an
- Mehrere claude-Prozesse laufen gleichzeitig mit dem Flag `--channels` in der Flotte

## Vorgehen
1. `ps aux | grep server.ts | grep -v grep` -- zähle, wie viele slack-channel-server.ts-Prozesse laufen
2. Bei >1 Instanz: `ps -o pid,ppid,command -p <pid>` für jeden Elternprozess. Am Ende der ppid-Kette sollte `claude --continue ... --channels plugin:...` stehen. Nennt das Flag `--channels` NICHT dieses Plugin, wurde das Plugin zusätzlich aus `enabledPlugins` geladen.
3. Prüfe die benutzerweite Aktivierung: `grep -A5 enabledPlugins ~/.claude/settings.json`. Steht das problematische Plugin hier auf `true`, lädt es jeder Agent.
4. Überschreibe es auf Projektebene: `<projekt>/.claude/settings.json` -> `{"enabledPlugins": {"<plugin>@<marketplace>": false}}`. Projekt > Benutzer (Vorrang).
5. In der projektweiten settings.json des betreffenden Agenten selbst LASS es auf `true`; dort bleibt es ausdrücklich aktiviert.
6. Beende die überflüssigen Kanal-Prozesse (kill <pid>) oder starte die tmux-Session neu, in der sie laufen.
7. Überprüfen: `ps aux | grep server.ts | grep -v grep` -- das Plugin sollte nur in der Session auf Agentenebene laufen.

## Stolperfallen
- Der Socket-Mode-Fehler ist STILL: Slack verteilt die Last zweier aktiver Socket-Mode-Verbindungen ungefähr reihum, daher geht die HÄLFTE der Events an den "nicht zuhörenden" server.ts und wird dort verworfen. KEINE Warnung, KEIN Fehler -- nur "Nachrichten verschwinden".
- Die benutzerweiten `~/.claude/settings.json.allowedChannelPlugins` und `enabledPlugins` sind *VERSCHIEDENE* Dinge. `allowedChannelPlugins` setzt nur das Flag `--channels plugin:X` auf die Positivliste; geladen wird das MCP in jedem Agenten durch `enabledPlugins.X: true`.
- WEGEN der Flotten-Architektur (jeder Agent ist eine claude-code-Instanz) ist das kein Problem eines einzelnen Hosts -- jeder Agent öffnet unabhängig einen Socket, und die Slack-Seite kann sie in einem Workspace nicht auseinanderhalten.
- Bei Telegram zeigt es sich NICHT als "verschwindende Events", sondern als **Lock-Kampf**: Die Telegram Bot API basiert auf Long-Polling, und Telegram sperrt die Session (409 Conflict), wenn zwei Instanzen pollen -- die beiden Agenten werfen sich gegenseitig immer wieder hinaus. Symptom: Wenn die tmux-Session von Agent X neu startet, meldet das telegram-MCP von Agent Y "disconnected", und umgekehrt. **Lösung**: In der `.claude/settings.json` auf Projektebene jedes Agenten, der NICHT über telegram kommuniziert, setze `enabledPlugins.telegram@claude-plugins-official: false`. Ein globales `unset TELEGRAM_BOT_TOKEN` im Startskript agent-process.ts reicht NICHT, weil das telegram-Plugin auch aus der `.env` im State-Verzeichnis liest (die Umgebungsvariable SLACK_STATE_DIR ist gesetzt, TELEGRAM_STATE_DIR aber nicht -- daher fällt das telegram-Plugin auf die globale `~/.claude/channels/telegram/.env` zurück, die das Token des Orchestrator-Agenten enthält).
- **Kanal-Richtlinie ist getrennt von der DM-Richtlinie**: Am Gate des slack-channel-Plugins sind die DM-Richtlinie (`access.dmPolicy` + `allowFrom`) und die Kanal-Richtlinie (`access.channels[channelId]`) VOLLSTÄNDIG getrennt. Ein leeres `channels: {}` verwirft jede Kanalnachricht (sogar eine @-Erwähnung). Opt-in pro Kanal: `channels[C...]: {allowFrom: [U...], requireMention: true}`. Daraus entsteht ein UX-Fehler: Nach dem Setup erwähnt der Benutzer den Bot in einem Kanal per @, der Bot bleibt still, und es folgt eine halbe Stunde Fehlersuche. Benutzerfreundliche Lösung: Das Dashboard fragt regelmäßig das Journal ab, das in die Umgebungsvariable SLACK_AUDIT_LOG geschrieben wird, eine Tabelle pending_channel_requests aus den gate.inbound.drop-Einträgen, und ein Freigeben/Ablehnen-Button auf dem Dashboard.
- **Falle der VERWALTETEN Positivliste (Claude Code 2.1.143)**: `allowedChannelPlugins` ist eine VERWALTETE Einstellung (Admin-Richtlinie auf Systemebene). Unter macOS liegt sie in `/Library/Application Support/ClaudeCode/managed-settings.json`. Weder die benutzerweite `~/.claude/settings.json` noch die `.claude/settings.json` auf Projektebene reicht -- der tmux-Bereich zeigt die Warnung "plugin:X · not on the approved channels allowlist". Die MCP-Plugin-Tools sind trotzdem verbunden (8 Tools), ABER Claude Code deaktiviert den eingehenden Benachrichtigungsweg `notifications/claude/channel` in den Chat. server.ts empfängt die Events (es schreibt in sessions/, ein Smoke-Test bestätigt es), aber Claude Code verschluckt sie -- der Bereich bleibt untätig, und es erscheint kein `<channel source="slack" ...>`-Tag. Lösung: Für `mkdir -p "/Library/Application Support/ClaudeCode"` + das Anlegen der managed-settings.json mit allowedChannelPlugins ist sudo nötig.

## Überprüfung
- 1 slack-channel-server.ts-Prozess läuft (`pgrep -af 'slack-channel.*server.ts' | wc -l` == 1)
- Sein Elternprozess gehört zum AGENTEN (`ps -o command -p <ppid>` enthält den Namen des Agenten oder das Flag `--channels plugin:slack-channel`)
- Die DM des Inhabers erscheint im tmux-Bereich des Slack-Agenten in einem `<channel source="slack" ...>`-Tag
