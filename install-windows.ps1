# Marveen - Windows installer (WSL-based)
# Run in PowerShell: .\install-windows.ps1

# NOTE: wsl.exe emits its output as UTF-16LE, so PowerShell captures each char
# followed by a \0 byte ("U\0b\0u\0n\0t\0u\0"). `-match "Ubuntu"` then fails ->
# the script thinks Ubuntu is missing, re-runs `wsl --install -d Ubuntu` and
# exits EVERY time, never reaching [3/5] (2026-06-04 re-entry bug, card
# 3BB2E738). Fix: strip the stray \0 from wsl output before matching (see the
# `-replace "`0", ""` at each wsl-capture site below). We intentionally do NOT
# touch [Console]::OutputEncoding globally -- that can garble the banner glyphs
# on Windows PowerShell 5.1; the targeted null-strip is side-effect-free.


# LANGDE5W1220: the messages in German (the default of the German edition), English and Hungarian.
# MARVEEN_LANG=en or MARVEEN_LANG=hu picks the other two. WSLENV carries a set key into WSL, so install-linux.sh
# speaks the same language (without it, install-linux.sh defaults to German too).
$lang = if ($env:MARVEEN_LANG -eq 'en' -or $env:MARVEEN_LANG -eq 'hu') { $env:MARVEEN_LANG } else { 'de' }
$yes = @{ de = 'j'; en = 'y'; hu = 'i' }[$lang]
if ($env:MARVEEN_LANG) { $env:WSLENV = if ($env:WSLENV) { "$($env:WSLENV):MARVEEN_LANG/u" } else { 'MARVEEN_LANG/u' } }
$msg = @{
    tagline = @{ de = 'Dein KI-Team, das arbeitet, während du schläfst.'; en = 'Your AI team, running while you sleep.'; hu = 'AI csapatod, ami fut amíg te alszol.' }
    subtitle = @{ de = '  Windows-Installer (auf WSL-Basis)'; en = '  Windows installer (WSL-based)'; hu = '  Windows telepítő (WSL alapú)' }
    step1 = @{ de = '[1/3] WSL wird geprüft...'; en = '[1/3] Checking WSL...'; hu = '[1/3] WSL ellenőrzés...' }
    wsl_ok = @{ de = '  ✓ WSL installiert'; en = '  ✓ WSL installed'; hu = '  ✓ WSL telepítve' }
    wsl_missing = @{ de = '  ✗ WSL nicht gefunden'; en = '  ✗ WSL not found'; hu = '  ✗ WSL nem található' }
    wsl_runs = @{ de = '  Marveen läuft in WSL (Windows Subsystem for Linux).'; en = '  Marveen runs in WSL (Windows Subsystem for Linux).'; hu = '  A Marveen WSL-ben fut (Windows Subsystem for Linux).' }
    run_admin = @{ de = '  Führe zur Installation als Administrator aus:'; en = '  To install it, run as administrator:'; hu = '  Telepítéshez futtasd rendszergazdaként:' }
    rerun = @{ de = '  Starte dieses Skript nach dem Neustart erneut.'; en = '  After the restart, run this script again.'; hu = '  Újraindítás után futtasd újra ezt a scriptet.' }
    ask_wsl = @{ de = '  Soll ich WSL jetzt installieren? (j/n)'; en = '  Install WSL now? (y/n)'; hu = '  Telepítsem most a WSL-t? (i/n)' }
    wsl_installing = @{ de = '  WSL-Installation wird gestartet (Administratorrechte erforderlich)...'; en = '  Starting the WSL install (administrator rights required)...'; hu = '  WSL telepítés indítása (rendszergazda jogok szükségesek)...' }
    wsl_done = @{ de = '  WSL ist installiert. Starte den Rechner neu und führe dieses Skript danach erneut aus.'; en = '  WSL is installed. Restart the computer, then run this script again.'; hu = '  WSL telepítve. Indítsd újra a gépet, majd futtasd újra ezt a scriptet.' }
    step2 = @{ de = '[2/3] Linux-Distribution wird geprüft...'; en = '[2/3] Checking the Linux distribution...'; hu = '[2/3] Linux disztribúció ellenőrzés...' }
    ubuntu_ok = @{ de = '  ✓ Ubuntu verfügbar ({0})'; en = '  ✓ Ubuntu available ({0})'; hu = '  ✓ Ubuntu elérhető ({0})' }
    ubuntu_installing = @{ de = '  Ubuntu wird installiert...'; en = '  Installing Ubuntu...'; hu = '  Ubuntu telepítése...' }
    ubuntu_done = @{ de = '  ✓ Ubuntu installiert'; en = '  ✓ Ubuntu installed'; hu = '  ✓ Ubuntu telepítve' }
    first1 = @{ de = '  Beim ersten Start von Ubuntu legst du einen Linux-'; en = '  On its first start, Ubuntu asks you to create a Linux'; hu = '  Az Ubuntu első indításakor létre kell hoznod egy Linux' }
    first2 = @{ de = '  Benutzernamen und ein Passwort an. Hat die Installation'; en = '  user name and password. If the install has just opened'; hu = '  felhasználónevet és jelszót. Ha a telepítés most rögtön' }
    first3 = @{ de = '  das Ubuntu-Fenster schon geöffnet, richte das Konto dort ein.'; en = '  the Ubuntu window, set up the account there.'; hu = '  megnyitotta az Ubuntu ablakot, állítsd be ott a fiókot.' }
    step3 = @{ de = '[3/3] Installation in Ubuntu (install-linux.sh)...'; en = '[3/3] Installing in Ubuntu (install-linux.sh)...'; hu = '[3/3] Telepítés az Ubuntu-ban (install-linux.sh)...' }
    ask_continue = @{ de = '  Soll ich die Installation in Ubuntu jetzt fortsetzen? (j/n) [j]'; en = '  Continue the install in Ubuntu now? (y/n) [y]'; hu = '  Folytassam most a telepítést az Ubuntu-ban? (i/n) [i]' }
    installed = @{ de = '  ✓ Marveen ist in Ubuntu installiert (install-linux.sh).'; en = '  ✓ Marveen is installed in Ubuntu (install-linux.sh).'; hu = '  ✓ Marveen telepítve az Ubuntu-ban (install-linux.sh).' }
    failed = @{ de = '  ✗ Die Installation in Ubuntu wurde nicht abgeschlossen (Exit-Code: {0}).'; en = '  ✗ The install in Ubuntu did not finish (exit code: {0}).'; hu = '  ✗ A telepítés az Ubuntu-ban nem fejeződött be (kilépési kód: {0}).' }
    fresh_hint = @{ de = '  Bei einem frischen Ubuntu heißt das oft, dass zuerst ein Neustart oder die Einrichtung des Kontos nötig ist.'; en = '  On a fresh Ubuntu this often means a restart or the account setup is needed first.'; hu = '  Friss Ubuntu-nál ez gyakran azt jelenti, hogy előbb újraindítás vagy a fiók beállítása kell.' }
    finish1 = @{ de = '  So schließt du ab: Starte Ubuntu (Startmenü -> Ubuntu), richte'; en = '  To finish: start Ubuntu (Start menu -> Ubuntu), set up'; hu = '  Fejezd be így: indítsd el az Ubuntu-t (Start menü -> Ubuntu), állítsd' }
    finish2 = @{ de = '  den Benutzer ein, falls noch nicht geschehen, und führe in der Ubuntu-Shell aus:'; en = '  the user if you have not yet, then run in the Ubuntu shell:'; hu = '  be a felhasználót ha még nem tetted, majd az Ubuntu shellben futtasd:' }
    finish3 = @{ de = '  (oder starte dieses PowerShell-Skript erneut, falls der Rechner neu gestartet werden muss)'; en = '  (or run this PowerShell script again if the computer needs a restart)'; hu = '  (vagy indítsd újra ezt a PowerShell scriptet, ha kell a gép-újraindítás)' }
}
function T([string]$key) { return $msg[$key][$lang] }

Write-Host ""
Write-Host "  ▐▛███▜▌   Marveen" -ForegroundColor Cyan
Write-Host (" ▝▜█████▛▘  " + (T 'tagline')) -ForegroundColor Cyan
Write-Host "   ▘▘ ▝▝" -ForegroundColor DarkCyan
Write-Host ""
Write-Host (T 'subtitle') -ForegroundColor DarkGray
Write-Host ""

# Step 1: Check if WSL is available
Write-Host (T 'step1') -ForegroundColor White

$wslInstalled = $false
try {
    $wslOutput = (wsl --status 2>&1 | Out-String) -replace "`0", ""
    if ($LASTEXITCODE -eq 0 -or $wslOutput -match "Default Distribution") {
        $wslInstalled = $true
        Write-Host (T 'wsl_ok') -ForegroundColor Green
    }
} catch {}

if (-not $wslInstalled) {
    Write-Host (T 'wsl_missing') -ForegroundColor Red
    Write-Host ""
    Write-Host (T 'wsl_runs') -ForegroundColor Yellow
    Write-Host (T 'run_admin') -ForegroundColor Yellow
    Write-Host ""
    Write-Host "    wsl --install" -ForegroundColor Cyan
    Write-Host ""
    Write-Host (T 'rerun') -ForegroundColor Yellow
    Write-Host ""

    $doInstall = Read-Host (T 'ask_wsl')
    if ($doInstall -eq $yes) {
        Write-Host (T 'wsl_installing') -ForegroundColor Yellow
        Start-Process -Verb RunAs -FilePath "wsl" -ArgumentList "--install" -Wait
        Write-Host ""
        Write-Host (T 'wsl_done') -ForegroundColor Green
        exit 0
    }
    exit 1
}

# Step 2: Check WSL distro
Write-Host ""
Write-Host (T 'step2') -ForegroundColor White

# The distro may be registered as "Ubuntu", "Ubuntu-24.04", ... -- target the
# name that is actually there, not a hard-coded "Ubuntu".
$distros = (wsl --list --quiet 2>&1 | Out-String) -replace "`0", ""
$distroName = ($distros -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ -match "^Ubuntu" } | Select-Object -First 1)
$freshUbuntu = $false
if ($distroName) {
    Write-Host ((T 'ubuntu_ok') -f $distroName) -ForegroundColor Green
} else {
    Write-Host (T 'ubuntu_installing') -ForegroundColor Yellow
    wsl --install -d Ubuntu
    $distroName = "Ubuntu"
    $freshUbuntu = $true
    Write-Host (T 'ubuntu_done') -ForegroundColor Green
    Write-Host ""
    Write-Host (T 'first1') -ForegroundColor Yellow
    Write-Host (T 'first2') -ForegroundColor Yellow
    Write-Host (T 'first3') -ForegroundColor Yellow
    Write-Host ""
}

# Step 3: hand over to install-linux.sh INSIDE WSL, with interactive stdin.
#
# This is the ONLY install path now, whether Ubuntu was just installed or was
# already there. The old steps 3-5 passed multi-line PowerShell here-strings to
# `wsl bash -c`, and that transport is broken in three independent ways
# (measured on Windows PowerShell 5.1 + WSL2): every line keeps a trailing CR
# from the CRLF script file (bash: "set: invalid option" on line 1), PowerShell
# strips the embedded double quotes when building the native command line
# (syntax errors), and PowerShell expands the `$VAR`s meant for bash with its
# own values (empty INSTALL_DIR, a Windows-side PATH). bash then exited 2, the
# exit code was never checked, and the script printed "Függőségek telepítve" ("dependencies installed").
# Worse, a quote on the WEB_PORT line made Windows PowerShell 5.1 refuse to
# PARSE the file at all ("The token '&&' is not a valid statement separator"),
# so on 5.1 the installer stopped before running a single step. install-linux.sh
# does everything those steps did (and much more: auth check, systemd units,
# channel pairing), so the duplicate is removed instead of patched.
Write-Host ""
Write-Host (T 'step3') -ForegroundColor White
if ($freshUbuntu) {
    $cont = Read-Host (T 'ask_continue')
    $go = ([string]::IsNullOrEmpty($cont) -or $cont -eq $yes)
} else {
    $go = $true
}
if ($go) {
    # No double quotes and no `$` inside this string on purpose: nothing for
    # PowerShell to strip or expand on its way to bash. The script is saved to
    # a file first so bash gets the terminal as stdin and the prompts work.
    # KISFSREPO1220: the German edition's repository and branch, written out (no `$` may reach bash);
    # the branch is the same default as MARVEEN_DEFAULT_REF in install-linux.sh.
    wsl -d $distroName -- bash -c "curl -fsSL https://raw.githubusercontent.com/kisfs/marveen-de/feat/lang-de-full/install-linux.sh -o /tmp/marveen-install.sh && MARVEEN_REF=feat/lang-de-full bash /tmp/marveen-install.sh"
    if ($LASTEXITCODE -eq 0) {
        Write-Host ""
        Write-Host (T 'installed') -ForegroundColor Green
        exit 0
    }
    Write-Host ""
    Write-Host ((T 'failed') -f $LASTEXITCODE) -ForegroundColor Red
    if ($freshUbuntu) {
        Write-Host (T 'fresh_hint') -ForegroundColor Yellow
    }
}
Write-Host ""
Write-Host (T 'finish1') -ForegroundColor Yellow
Write-Host (T 'finish2') -ForegroundColor Yellow
Write-Host "    curl -fsSL https://raw.githubusercontent.com/kisfs/marveen-de/feat/lang-de-full/install-linux.sh -o install.sh && MARVEEN_REF=feat/lang-de-full bash install.sh" -ForegroundColor Cyan
Write-Host (T 'finish3') -ForegroundColor DarkGray
if ($go) { exit 1 }
exit 0
