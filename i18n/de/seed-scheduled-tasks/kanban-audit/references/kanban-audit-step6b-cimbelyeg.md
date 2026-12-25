# Kanban-Audit: 6b. vordatierter Zeitstempel im Titel (Referenzen)

6b. **Detektor für VORDATIERTE ZEITSTEMPEL IM TITEL** (eingeführt am 2026-08-25, weil der Fehler zum vierten Mal passiert ist):
   die in einen Kartentitel geschriebene Uhrzeit kann GESCHÄTZT sein, und in einer langen Session sammelt sie eine MONOTON WACHSENDE Abweichung an
   (gemessener Fall: 17 Karten, von +16 Minuten bis +189 Minuten). Maßgeblich ist `updated_at`, nicht die in den Titel kopierte Uhrzeit:
   das ist eine Denormalisierung, und die Kopie kann abdriften.
   ```bash
python3 -I - <<'PY'
import datetime, json, re, subprocess, time
API = ["bash", "{{INSTALL_DIR}}/scripts/marveen-api.sh"]
def api(*args):
    r = subprocess.run(API + list(args), capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise SystemExit(f"ERROR: {' '.join(args)} -> rc={r.returncode} {r.stderr.strip()[:200]}")
    return json.loads(r.stdout)
# IMPORTANT: the pattern must ALSO match the 'HH:1x' form, otherwise you get a silent zero
pat = re.compile(r'(\d{4}-\d{2}-\d{2})\s+(\d{2}):(\d)[\dxX]')
def drift(c):  # minutes the title claims ahead of updated_at, or None
    if c.get('archived_at') or not c.get('updated_at'):
        return None
    real = datetime.datetime.fromtimestamp(c['updated_at']); m = pat.search(c.get('title') or '')
    if not m or m.group(1) != real.strftime('%Y-%m-%d'):
        return None
    d = (real.replace(hour=int(m.group(2)), minute=int(m.group(3))*10, second=0) - real).total_seconds() / 60
    return (m.group(0)[-5:], real.strftime('%H:%M'), d) if d > 10 else None
# positive control, no card is written: a fixed probe whose title claims 11:2x for an updated_at of 10:00
probe = {'id': 'CONTROL', 'title': '2026-01-15 11:2x control', 'updated_at': int(time.mktime((2026, 1, 15, 10, 0, 0, 0, 0, -1)))}
if not drift(probe):
    raise SystemExit("ERROR: the pattern does not even find the control title, the zero is not measured")
cards = api("kanban-list", "--json")
hits = [(c, drift(c)) for c in cards if drift(c)]
print(f'Title stamp: examined={len(cards)}, hits={len(hits)}, control=ok' + ('' if cards else ' (could not measure)'))
for c, (claim, real, d) in hits:
    print(c['id'], '| title claims', claim, '| actual', real, '| +%d min' % d)
PY
   ```
   **Bei einem Treffer:** die Runde korrigiert ihn NICHT, sie meldet nur: die Anzahl und die Karten-IDs kommen in den
   Bericht, das Korrigieren des Titels ist Handarbeit (darüber entscheidet der Zuständige der Karte oder der Inhaber). Warum: bei jeder echten
   Änderung des Titels setzt das Dashboard auch `updated_at` auf den Zeitpunkt der Änderung (und stempelt die Elternkette
   und den Feldverlauf ebenfalls), "den Titel korrigieren, `updated_at` nicht verschieben" ist über die
   API also nicht möglich: der korrigierte Titel würde im Moment des Schreibens wieder vom aufgefrischten `updated_at` abweichen, und die
   Karte sähe für die altersbasierten Detektoren fälschlich frisch aus. Schreib auch die Kommentare nicht um -- der
   Verlauf muss lesbar bleiben.
   **Kontrolle, damit die Null nicht blind ist:** in jedem Lauf lässt der Block das Muster auch auf einem eingebauten, festen
   Kontrolltitel laufen (er schreibt keine Karte); ist das kein Treffer, hält er mit einer `ERROR:`-Zeile an, und der Schritt ist
   `not measured`.
   Bericht: examined=N,hits=K,0→notmeasured.
