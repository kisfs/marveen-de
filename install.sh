#!/bin/bash
# Marveen - OS-detect wrapper
# Detects the operating system and launches the appropriate installer.

# ── Language selection ────────────────────────────────────────────────────────
# INSTNONINTER1118: --non-interactive asks nothing; MARVEEN_LANG or the default.
# German edition (LANGDEDEFAULT1219): German is the default and the first choice; English keeps number 2.
for __a in "$@"; do [ "$__a" = --non-interactive ] && MARVEEN_LANG="${MARVEEN_LANG:-de}"; done
if [[ -z "${MARVEEN_LANG:-}" ]]; then
  echo ""
  echo "  🌍  1. Deutsch (DE)    2. English (EN)    3. Magyar (HU)"
  read -rp "  Sprache / Language / Nyelv [1/2/3, default: 1]: " _LANG_CHOICE
  case "${_LANG_CHOICE:-1}" in
    2|en|EN) MARVEEN_LANG=en ;;
    3|hu|HU) MARVEEN_LANG=hu ;;
    *) MARVEEN_LANG=de ;;
  esac
fi
# LANGFALLBACKEN1209: the installer itself speaks MARVEEN_LANG (install-lang.sh has de: lines, and falls back to en per
# key). Everything after it speaks hu or en: another language code is written to .lang as en, never Hungarian, because
# the readers of .lang (start/stop/update/doctor/channels, the hooks) know hu|en only and read anything else as hu.
case "$MARVEEN_LANG" in hu|en) _MARVEEN_LANG_FILE="$MARVEEN_LANG" ;; [a-z][a-z]) _MARVEEN_LANG_FILE=en ;; *) _MARVEEN_LANG_FILE="$MARVEEN_LANG" ;; esac
export MARVEEN_LANG
# Save language choice for update.sh and other scripts
echo "$_MARVEEN_LANG_FILE" > "$(dirname "$0")/.lang"
# ─────────────────────────────────────────────────────────────────────────────

case "$(uname -s)" in
  Darwin)
    exec "$(dirname "$0")/install-macos.sh" "$@"
    ;;
  Linux)
    exec "$(dirname "$0")/install-linux.sh" "$@"
    ;;
  *)
    if [[ "${MARVEEN_LANG:-de}" == "de" ]]; then
      echo "Dieses Betriebssystem wird nicht unterstützt: $(uname -s)"
      echo "Unterstützt werden: macOS (Darwin), Linux (Ubuntu/Debian + Fedora/Nobara/RHEL)"
    elif [[ "${MARVEEN_LANG:-de}" != "hu" ]]; then
      echo "Unsupported operating system: $(uname -s)"
      echo "Supported: macOS (Darwin), Linux (Ubuntu/Debian + Fedora/Nobara/RHEL)"
    else
      echo "Nem támogatott operációs rendszer: $(uname -s)"
      echo "Támogatott: macOS (Darwin), Linux (Ubuntu/Debian + Fedora/Nobara/RHEL)"
    fi
    exit 1
    ;;
esac
