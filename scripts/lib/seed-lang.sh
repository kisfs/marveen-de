#!/bin/bash
# PERSONAESC1107 seed A (Samu 72845, 73234): an English install gets the English seed texts. A seeded Markdown file
# `<rel>` (repo-relative: seed-skills/..., seed-scheduled-tasks/..., scheduled-tasks/...) may have an English version at
# `seed_en_rel <rel>`. On an install whose AGENT_TEXT_LANG is en (decided once by scripts/lib/persona-template.sh, only
# READ here) the seeders write the English version's bytes to the target path of `<rel>`. src/web/seed-lang.ts is the
# same rule for the dashboard's ensureDefaultScheduledTasks.
#
#   seed_lang <install dir>                 en|hu|de (persona-template.sh agent_text_lang, read only; de only when
#                                           the key is exactly de, every other reader serves that as en)
#   seed_en_rel <rel>                       the English version's repo-relative path (it may not exist)
#   seed_de_rel <rel>                       the German version's repo-relative path (it may not exist)
#   seed_src_for <install dir> <rel> <lang> the absolute file to read for <rel>: on de the German version when it
#                                           exists, on en and de the English version when it exists, else <rel> itself
#
# A seeder sources this once. Without it (an older image, a test harness that slices one loop out of a script) the
# caller defines the fallback: hu, the plain file, i.e. the behaviour before seed A.

# ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
# WHY AN UPDATER STEP LIVES IN THIS LANGUAGE HELPER (the updater hop, scripts/lib/updater-hop.sh).
# An update.sh that is already RUNNING on an install cannot be changed by a release: bash executes its old text to the
# end, and that old text writes the old finalizer. Every update.sh since v1.50 sources THIS file in its main shell
# right after its git pull and before it writes the finalizer, so this is the one place a release can reach it. When,
# and only when, an OLDER update.sh (one without MARVEEN_UPDATER_HOP, no hop already received, no rebase in progress)
# sources this file, the update continues in the update.sh the pull brought. Sourced from anywhere else (the new
# update.sh, the installers, seed-refresh, docker, a test), the block below does nothing at all: no function, no
# variable, no file, no process. Do not move it below the definitions, and do not drop it while installs from before
# the hop may still update.
# ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
# The caller test is a `case` on "${BASH_SOURCE[1]:-}", never "${BASH_SOURCE[1]##*/}": a caller that runs under set -u
# and sources this file from its top level has no BASH_SOURCE[1], and the bare form aborts it ("unbound variable").
case "${BASH_SOURCE[1]:-}" in
  update.sh|*/update.sh)
    if [ -z "${MARVEEN_UPDATER_HOP:-}" ] && [ -z "${MARVEEN_UPDATE_HOP_FROM:-}" ] && [ -n "${OLD_VERSION_FULL:-}" ] \
       && [ -z "${REBASE_OUTCOME:-}" ] && [ -f "${BASH_SOURCE[0]%/*}/updater-hop.sh" ]; then
      # shellcheck source=updater-hop.sh
      . "${BASH_SOURCE[0]%/*}/updater-hop.sh"
      marveen_updater_hop "$OLD_VERSION_FULL" "${STASHED_AUTO:-0}" "$@" || {
        # The pulled update.sh does not parse: back to the tree this update started from, its stash restored, a failure.
        marveen_updater_hop_refuse "$OLD_VERSION_FULL"
        if declare -F restore_stash_before_exit >/dev/null; then restore_stash_before_exit; fi
        RESULT_STATUS="failed"; RESULT_PHASE="updater-hop"
        RESULT_MSG="A letoltott update.sh nem ertelmezheto (bash -n); a frissites megallt, a korabbi verzio maradt."
        exit 1
      }
    fi
    ;;
esac

_seed_lang_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=persona-template.sh
. "$_seed_lang_dir/persona-template.sh"

# LANGDESEED1220: de when the key is exactly de (an install of the German edition, persona-template.sh keeps it), so the
# seeders read i18n/de/<rel>; a file without a German version falls back to the English one. hu and en as before.
seed_lang() {
  case "$(agent_text_lang "$1")" in
    en) if [ "$(_atl_value "$1")" = de ]; then printf 'de'; else printf 'en'; fi ;;
    *) printf 'hu' ;;
  esac
}

seed_en_rel() {
  case "$1" in *.md) printf 'i18n/en/%s' "$1" ;; esac
}

seed_de_rel() {
  case "$1" in *.md) printf 'i18n/de/%s' "$1" ;; esac
}

seed_src_for() {
  local install="$1" rel="$2" lang="$3" en de
  if [ "$lang" = de ]; then
    de="$(seed_de_rel "$rel")"
    if [ -n "$de" ] && [ -f "$install/$de" ] && [ ! -L "$install/$de" ]; then printf '%s' "$install/$de"; return 0; fi
    lang=en
  fi
  if [ "$lang" = en ]; then
    en="$(seed_en_rel "$rel")"
    # a regular file only, as update.sh seed_en_file: a symlink is never followed (Dani 73301 (1))
    if [ -n "$en" ] && [ -f "$install/$en" ] && [ ! -L "$install/$en" ]; then printf '%s' "$install/$en"; return 0; fi
  fi
  printf '%s' "$install/$rel"
}
