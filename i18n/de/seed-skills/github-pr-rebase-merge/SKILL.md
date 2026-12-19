---
name: github-pr-rebase-merge
description: Einen Stapel von GitHub-PRs nacheinander mergen, wenn sie dieselben Dateien berühren und kaskadierende Konflikte verursachen. Löst aus, wenn der Inhaber "merge the PRs sorban" oder Ähnliches sagt und die PRs aus externen Forks kommen (kein Zurück-Pushen auf den PR-Branch möglich).
---

# GitHub-PR Rebase + Merge für konfliktbehaftete Fork-PRs

## Wann verwenden

- 2+ offene PRs im selben Repo, die sich in Dateien überschneiden (z. B. `src/web.ts`)
- Die PRs kommen aus EXTERNEN Forks (head ref: `someuser:branch`), nicht aus deinem eigenen Repo
- Der Inhaber bittet dich, sie alle der Reihe nach zu mergen
- Du kannst nicht auf den PR-Branch pushen (kein Schreibzugriff auf den Fork)

## Das Kernproblem

Wenn zwei PRs (`A`, `B`) dieselbe Datei ändern, wird nach dem Merge des einen der andere in der GitHub-Oberfläche CONFLICTING, und `gh pr merge B` schlägt fehl. Eine rebasete Version kannst du nicht per Force-Push in einen externen Fork schieben, also bleiben zwei Möglichkeiten:

1. Der Autor rebaset manuell und pusht (langsam, hängt von einem Menschen ab)
2. **Du rebasest lokal, machst dann einen Squash-Merge in main und schließt den PR manuell** -- dieser Skill

## Vorgehen

### 1. Saubere Merges prüfen und durchführen (kein Konflikt)

```bash
gh pr view <N> --json mergeable,mergeStateStatus
# MERGEABLE + CLEAN -> gh pr merge N --squash --delete-branch
# UNKNOWN -> wait 5-10 seconds and query again (GitHub lazy-resolve)
# DIRTY + CONFLICTING -> take the conflict path
```

Nach jedem Merge:
```bash
git pull --ff-only origin main
sleep 8  # GitHub needs time to recompute the mergeable status
```

### 2. Konfliktpfad (Rebase + manueller Merge)

```bash
# 1. Pull the PR down to a local tracking branch
gh pr checkout <N>

# 2. Rebase it onto main
git rebase main
# There will be a conflict. Resolve the markers (<<<<<<< / ======= / >>>>>>>)
# Typical case: both branches added a new import to the same import block -- keep both
# Typical case: comment blocks -- combine them into one new comment
# Typical case: both modify the same function for different purposes -- read both and integrate

git add <resolved files>
git rebase --continue

# 3. Test locally
npm run typecheck
npx vitest run

# 4. Try to push to the PR branch
git push --force-with-lease
# If "rejected (stale info)" or "remote rejected" -> no write access, go to point 5
```

### 3. Wenn es keinen Push-Zugriff gibt (Fork-Szenario)

```bash
# Check out main, squash-merge the rebased branch
git checkout main
git merge --squash <rebased-branch-name>

# Commit with a co-author
git commit -m "$(cat <<'EOF'
<eredeti PR title> (#N)

Rebased and merged manually due to conflict with <prior PR or series>.

Co-authored-by: <author> <author-email>
EOF
)"

git push origin main

# Close the PR manually
gh pr close N --comment "Merged manually via rebase due to conflict with <prior PR>. See <commit-sha> on main." --delete-branch
```

## Stolperfallen

- **`gh pr merge` reicht bei CONFLICTING nicht.** Versuch es nicht, weil weder das Flag `--merge` noch `--rebase` das löst, wenn sich der Patch schlicht nicht anwenden lässt. Geh direkt zum lokalen Rebase.
- **Nach `gh pr checkout N` ist der Branch-Name der head ref des PR**, z. B. `v3-07-mcp-state-detection`. Lass dich nicht davon täuschen, dass er als lokaler Branch erscheint. Beim Push ist `origin` die FORK-URL (`<owner>/<repo>.git`), nicht dein eigenes origin.
- **Die Meldung "Skipped deleting the remote branch of a fork"** ist bei `gh pr close --delete-branch` normal. Es wird nur der lokale Branch gelöscht.
- **GitHub `mergeStateStatus: UNKNOWN`** ist ein Übergangszustand; er stellt sich in ~5-15 Sekunden ein. Sei nicht ungeduldig, warte.
- **Wenn eine Datei mehrere Konflikte durch Zeilennummer-Verschiebung hat** (z. B. 3-4 Markerblöcke), löse sie inhaltlich, nicht nur mechanisch. Lies den umgebenden Code und denk durch, was beide Versionen erreichen wollen.
- **Warum `co-authored-by` wichtig ist**: So schreibt GitHub den Commit weiterhin dem Autor zu, und der PR bekommt den Status "closed", nicht "merged", aber der Code ist drin.
- **Nachdem du nach main gepusht hast, wechselt der Zustand der ANDEREN offenen PRs von UNKNOWN zu CLEAN oder DIRTY.** Prüfe vor dem Merge bei jedem den Status erneut, weil der frisch gemergte Commit einen neuen Konflikt erzeugt haben kann.
- **Das Flag `--delete-branch` SCHLIESST gestapelte PRs, es mergt sie NICHT.** Wenn der Base-Branch des PR ein ANDERER feat-Branch ist (z. B. PR base = feat/slack-channel-request-workflow) und du den Eltern-PR mit `gh pr merge ... --delete-branch` mergst, wird die Base gelöscht und der Kind-PR wird automatisch `state=CLOSED` -- UND `gh pr reopen` liefert den Fehler "Cannot open the pull request" UND `gh pr edit --base main` liefert "Cannot change the base branch of a closed pull request". Lösung: Öffne einen neuen PR vom selben head-Branch (`gh pr create --base main --head <branch>`). Die frühere Review-Historie bleibt am alten PR; verlinke ihn mit einem Verweis ("Re-opened after the prior PR closed when its base branch was deleted").
- **Die Orchestrator-Installation bleibt auf einem Branch hängen**: Während der Auflösung von Rebase-Konflikten bleibt der lokale Git-Checkout des Orchestrator-Agenten versehentlich auf dem feat-Branch (z. B. nach `git push origin tmp:feat/X --force` aus `tmp-pr-rebase` bleibt der Checkout an Ort und Stelle). Der `Guard 1: refuse non-main branch` von update.sh fängt das ab, und `update.sh` beendet sich; das Dashboard listet jedoch `pending commits`, und der Button "Jetzt aktualisieren" lässt es so aussehen, als wärst du "auf der neuesten Version". Diagnose: `git -C <project-root> branch --show-current`. Lösung: `git stash push -u`, `git checkout main`, `git pull --ff-only`, `git stash pop`. Danach build+restart.

- **Die Kette `npm run build && stop && start && stash pop` verursacht einen SIGKILL/exit-137-OOM.** Verkette den manuellen Update-Ablauf nach dem Merge NICHT in einem einzigen Shell-Aufruf (der tsc-Build ist speicherhungrig, und während der Kette sammelt sich Speicher an → exit 137, unfertiger Build, Dienste down). Richtig: jeder Schritt in einem EIGENEN Aufruf (1: build, 2: stop, 3: start, 4: stash pop). Der kanonische Weg ist ohnehin `update.sh`, das es korrekt der Reihe nach erledigt.

- **`stop.sh` ENTLÄDT den launchd-Job → KeepAlive bringt ihn NICHT automatisch zurück.** In `com.<slug>.dashboard.plist` ist `KeepAlive=true`, ABER `stop.sh` fährt mit `launchctl unload` herunter. Unload ist ein ABSICHTLICHES Herunterfahren; KeepAlive startet nur nach einem ABSTURZ neu, NICHT nach einem Unload. Nach stop.sh bleibt der Hauptagent also down, bis `launchctl load` (start.sh) ihn wieder lädt. LEHRE: Wenn du `stop.sh` während eines Updates manuell ausführst, führe danach IMMER selbst `start.sh` aus; warte nicht auf den Inhaber. WICHTIG: `stop.sh` stoppt die Sub-Agenten ABSICHTLICH NICHT (nur die Hauptsession `${SLUG}-channels`; im Skript steht ein ausdrücklicher Kommentar dazu). Wenn die Sub-Agenten nach einem Update noch down sind, liegt es NICHT an stop.sh; untersuche es separat. Wiederherstellung einzeln: `POST /api/agents/<name>/start` (Bearer-Token) + Prüfung mit `tmux has-session -t agent-<name>`.

## Überprüfung

- Nach jedem PR: `gh pr view <N> --json state,mergedAt` -> MERGED oder CLOSED
- Am Ende: `gh pr list --limit 10` -> keiner der zu mergenden PRs darf auf der Liste stehen
- Am Ende: `npm run typecheck && npx vitest run` auf dem frischen main -> alles grün
- Am Ende: `git log --oneline -10` -> der Commit jedes PR ist auf main vorhanden

## Beispiel

Wenn der Inhaber schreibt: "8 PRs, go in order, review and merge", und 3 nacheinander kollidieren (weil jeder `src/web.ts` bearbeitet), liegt die Zeitschätzung bei ~3-5 Minuten pro PR mit Konflikt und ~30 Sekunden pro PR bei sauberem Merge. Sende bei 50 % ein Fortschritts-Update, damit der Inhaber weiß, dass du vorankommst.
