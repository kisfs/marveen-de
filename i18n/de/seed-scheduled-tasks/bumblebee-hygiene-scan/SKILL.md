---
name: bumblebee-hygiene-scan
description: Wöchentlicher Supply-Chain-Hygiene-Scan (Perplexity Bumblebee). Montag 09:00. Inventarisiert installierte Pakete, MCP-Konfigurationen und Erweiterungen und gleicht sie mit Katalogen bekannter Supply-Chain-Bedrohungen ab. Telegram-Alarm NUR bei Funden > 0.
---

# Bumblebee: wöchentlicher Supply-Chain-Scan

## Wann / Zweck
Montag 09:00. Die Flotte nutzt viele MCP-Server von Drittanbietern, automatisch installierte CLIs, Pakete und Skills, und das schafft ein Supply-Chain-Risiko. Die Aufgabe inventarisiert nur lesend und gleicht mit bekannten Bedrohungen ab.

## Binary
- Pfad: `~/.local/bin/bumblebee` (Go-Build, PIN v0.1.1)
- Quelle: `github.com/perplexityai/bumblebee` (Apache 2.0)
- Build: `git clone https://github.com/perplexityai/bumblebee && cd bumblebee && go build -o ~/.local/bin/bumblebee ./cmd/bumblebee` (Go >= 1.25 erforderlich)

## Ablauf

1. **Prüfen, ob das Binary existiert**:
```bash
if [ ! -x "$HOME/.local/bin/bumblebee" ]; then
  echo "bumblebee binary not found, skipping scan (install Go>=1.25 and build from github.com/perplexityai/bumblebee)"
  exit 0
fi
```
Fehlt das Binary (frischer Rechner ohne Go), überspringe den Scan sauber mit einer Logzeile auf Info-Ebene. Brich NICHT mit einem Fehler ab und sende KEINE Alarme.

2. **Threat-Intel-Kataloge finden**:
```bash
BB_CATALOG="$HOME/.claude/tools/bumblebee-threat-intel"
if [ ! -d "$BB_CATALOG" ] || [ -z "$(ls -A "$BB_CATALOG" 2>/dev/null)" ]; then
  # Try seeded catalogs from install dir
  SEED_CATALOG="{{INSTALL_DIR}}/seed-scheduled-tasks/bumblebee-hygiene-scan/threat-intel"
  if [ -d "$SEED_CATALOG" ] && [ -n "$(ls -A "$SEED_CATALOG" 2>/dev/null)" ]; then
    mkdir -p "$BB_CATALOG"
    cp "$SEED_CATALOG"/*.json "$BB_CATALOG/"
  else
    echo "No threat-intel catalogs found, skipping scan"
    exit 0
  fi
fi
```

3. **Scan ausführen** (nur lesend, ~3 Sek.):
```bash
~/.local/bin/bumblebee scan --profile baseline --exposure-catalog "$BB_CATALOG" > /tmp/bb-weekly.ndjson 2>/tmp/bb-weekly.err
```

4. **Funde auswerten**:
```bash
FINDING_COUNT=$(grep -c '"record_type":"finding"' /tmp/bb-weekly.ndjson 2>/dev/null || echo 0)
```

5. **Eine Null ist erst nach einer Positivkontrolle ein Beweis.** Die Ausgabe des Scans hat
mit und ohne geladenen Katalog dieselben Record-Typen, und nichts im
NDJSON sagt, ob der Katalog geladen wurde -- ein vertippter Pfad oder ein leeres
Katalogverzeichnis liefert dieselbe beruhigende Null wie ein sauberer Rechner (gemessen 2026-08-24).
Bevor du also eine 0 als sauber verbuchst, weise nach, dass der Abgleich überhaupt funktioniert:
```bash
# a) pick one certainly-installed package from today's scan
#    (the SCAN record's field is package_name)
grep '"record_type":"package"' /tmp/bb-weekly.ndjson | head -1 | \
  python3 -c "import sys,json; d=json.load(sys.stdin); print(d['ecosystem'], d['package_name'], d['version'])"
# b) write a one-entry synthetic catalog into a TEMP dir. CAREFUL: the CATALOG
#    entry's field is `package`, NOT `package_name` -- the two schemas differ,
#    and the wrong key makes the control itself fail silently (it then looks
#    exactly like a broken catalog load). Copy schema_version from a real
#    catalog file.
mkdir -p /tmp/bb-synth && cat > /tmp/bb-synth/synthetic.json << 'JSON'
{"schema_version": "<copy from a real catalog file>", "entries": [
  {"id": "SYNTH-1", "name": "synthetic control", "ecosystem": "<from a>",
   "package": "<from a>", "versions": ["<from a>"], "severity": "low", "source": "synthetic"}
]}
JSON
~/.local/bin/bumblebee scan --profile baseline --exposure-catalog /tmp/bb-synth | \
  grep -c '"record_type":"finding"'   # must be > 0
rm -rf /tmp/bb-synth
```
Liefert die Kontrolle Funde, ist die heutige echte 0 eine echte Null. Liefert die Kontrolle
0, melde NICHT sauber, sondern melde INSTRUMENT FAILURE (und prüfe zuerst die Feldnamen
deiner synthetischen Datei: das ist die billigere der beiden Ursachen).
Lege die synthetische Datei NIE in das echte Katalogverzeichnis.

6. **Telegram NUR bei Funden > 0**: sende einen Alarm mit den Fund-Details (Ökosystem, Paket, Version, welcher Bedrohungskatalog angeschlagen hat). Bei 0 Funden UND bestandener Positivkontrolle: bleib still (Heartbeat-Stil, nur eine Zeile im Transkript). Eine Null ohne die Kontrolle ist UNGEPRÜFT und muss auch so gemeldet werden, nicht als sauber.

7. **Monatliche Threat-Intel-Aktualisierung** (etwa alle 30 Tage). Knüpfe die 30-Tage-Regel an
einen Marker für die Aktualisierungsprüfung, NICHT an die mtime der Katalogdateien: die mtime der Katalogdateien
ändert sich nie, solange Upstream unverändert ist, eine mtime-Regel klont also bei jedem
wöchentlichen Lauf neu, sobald die Dateien älter als 30 Tage sind (gemessen 2026-09-07: 35 Tage alte
Dateien, Upstream byte-identisch -- der Klon war reine Verschwendung). Vergleiche den Inhalt,
kopiere nur bei Änderung und setze den Marker in jedem Fall:
```bash
MARKER="$BB_CATALOG/.last-refresh-check"
if [ -z "$(find "$MARKER" -mtime -30 2>/dev/null)" ]; then
  cd /tmp && rm -rf bb-ti-update
  git clone -q --depth 1 https://github.com/perplexityai/bumblebee.git bb-ti-update 2>/dev/null
  if [ -d bb-ti-update/threat_intel ]; then
    LOCAL_SUM=$(cat "$BB_CATALOG"/*.json 2>/dev/null | shasum -a 256 | cut -d' ' -f1)
    UPSTREAM_SUM=$(cat bb-ti-update/threat_intel/*.json | shasum -a 256 | cut -d' ' -f1)
    if [ "$LOCAL_SUM" != "$UPSTREAM_SUM" ]; then
      cp bb-ti-update/threat_intel/*.json "$BB_CATALOG/"
    fi
  fi
  rm -rf bb-ti-update
  touch "$MARKER"
fi
```

## Stolperfallen
- Funde erscheinen NUR mit dem Flag `--exposure-catalog` (sonst immer 0). Die Kataloge liegen in `~/.claude/tools/bumblebee-threat-intel/`.
- **Der Scan ist beim Katalog fail-open**: mit einem vertippten Katalogpfad oder einem leeren Katalogverzeichnis hat die Ausgabe dieselben Record-Typen wie ein gesunder Lauf, und nichts darin sagt, dass der Katalog nicht geladen wurde. Eine Null ohne die Positivkontrolle aus Schritt 5 ist eine Zahl, die niemand geprüft hat.
- Ist Go nicht verfügbar (< 1.25 oder nicht installiert), lässt sich das Binary nicht bauen. Die Aufgabe muss dann SAUBER ÜBERSPRINGEN, nicht abstürzen.
- 0 Funde bedeutet NICHT absolute Sicherheit, sondern nur, dass die Bedrohungen aus den aktuell geladenen Katalogen nicht vorhanden sind. Nenne keine feste Bedrohungszahl aus dem Gedächtnis -- sie veraltet (hier hielt sich eine Zahl von "6 Bedrohungen", während die echten Kataloge 12 Dateien / 1099 Einträge enthielten); wenn die Zahl gebraucht wird, zähle sie aus den `entries`-Arrays der geladenen Katalogdateien.
- KEIN Spam: 0 Funde = keine Telegram-Nachricht.
- Die mitgelieferten Kataloge in seed-scheduled-tasks sind ein Bootstrap-Fallback. Die monatliche Aktualisierung hält sie aktuell.
- BLINDER FLECK BEIM STILLEN ÜBERSPRINGEN (gemessen 2026-08-10): fehlt das Binary -- keine Go-Toolchain auf dem Rechner (`go: command not found`), oder es wurde einfach nie gebaut --, endet Schritt 1 jeden Montag mit exit 0, während die Kataloge scheinbar intakt daliegen. "Sauber überspringen + kein Telegram" heißt dann, dass die Abdeckungslücke dauerhaft unsichtbar bleibt: kein Alarm, kein Transkript, das jemand liest, Woche für Woche. REGEL: beim Überspringen prüfe vor `exit 0`, ob schon eine `hot`-Erinnerung zu dieser Lücke existiert (`GET /api/memories?q=bumblebee&strict=1`), und schreibe eine, falls nicht. **Das `&strict=1` ist die ganze Prüfung** (MEMKERESVAK917): ohne diesen Parameter ist die Suche nachsichtig, sie antwortet also, wenn keine Erinnerung passt, mit dem, was die übrig gebliebenen Füllwörter hereingezogen haben, und der Abwesenheitstest liest das als "existiert schon" und schreibt nie. Gemessen am Store des Inhabers mit einer natürlich formulierten Anfrage genau dieser Form -- `q=bumblebee binary hianyzik Go toolchain nincs` -- antwortete der Endpunkt `X-Memory-Search: strict=false; relaxed=true; hits=50`. Fünfzig Zeilen, keine davon die gesuchte Erinnerung. Mit `strict=1` bedeutet eine leere Antwort genau das, wonach sie aussieht. Genau das bringt die Lücke in die Dream Engine / napindito Top-3, statt dass sie verschwindet. Die Kein-Telegram-Regel verbietet Spam, NICHT das Festhalten.
- Führe Schritt 7 (Katalog-Aktualisierung) NICHT aus, wenn das Binary fehlt. Threat Intel für einen Scanner zu aktualisieren, der nicht laufen kann, ist reiner Leerlauf -- und ein `git clone` + `cp` über das Katalogverzeichnis ist eine Änderung ohne jeden Nutzen. Erst das Binary reparieren, danach aktualisieren.
- Das Binary zu bauen heißt, eine ganze Go-Toolchain (`brew install go`) auf dem Rechner des Inhabers zu installieren. Das ist eine Entscheidung des Inhabers, keine autonome -- eskaliere und warte, installiere NICHT selbst.


## Überprüfung
- Der Scan endet mit exit 0, der scan_summary-Record zeigt status=complete.
- Zu einem Ergebnis mit 0 Funden gab es eine bestandene Positivkontrolle (Schritt 5), oder der Bericht sagt, dass die Null UNGEPRÜFT ist.
- Funde > 0 lösen einen Telegram-Alarm aus; geprüfte 0 Funde = Stille.
