// /status collector (CMD920 3.5): every row is MEASURED and names its source.
//
// Rules:
//   - each row has its own try/catch: one throwing collector never takes the
//     others down; the broken row stays in the output with its error;
//   - what cannot be measured says so ("nem mérhető (<ok>)") and STAYS in the
//     output -- a vanished row would read as "nothing to report";
//   - nothing here touches the network. The Anthropic status is fetched by the
//     caller in parallel (routes/status.ts) and passed in, so a slow
//     status.claude.com never blocks the local rows, and `?only=system` stays
//     network-free.
//   - the local part is cached for 60 s.

import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PROJECT_ROOT, STORE_DIR, MAIN_AGENT_ID, APP_TZ } from '../config.js'
import { readEnvFile } from '../env.js'
import { getDb, getDbFileSizeMb } from '../db.js'
import { resolveFromPath } from '../platform.js'
import {
  projectsDirFor,
  readActiveModelFromProjectDir,
  readContextTokensFromProjectDir,
} from './active-model.js'
import { configDirFor } from './main-transcript-root.js'
import { readConfiguredMainModel } from './channel-monitor.js'
import { gromzoCommandsState, type GromzoRound } from './gromzo-commands.js'
import { readModelFallbackConfig } from './model-fallback-store.js'
import { readMarveenTelegramConfig } from './telegram.js'
import { resolveOwnerChatId } from '../owner-chat.js'
import { resolveOwnerIdentity, ownerUnsetNotice, readDiscordOwnerSetting } from '../owner-identity.js'
import { channelStateDir } from '../channel-provider.js'
import { readGateConfig } from './context-restart-gate-store.js'
import { readQuotaSnapshot, DEFAULT_MAX_AGE_SEC, type QuotaSnapshot, type QuotaWindow } from './quota.js'
import { getAgentRunningSince } from './agent-process.js'
import { MAIN_CHANNELS_SESSION } from './main-agent.js'
import { listScheduledTasks } from './scheduled-tasks-io.js'
import { computeNextRun } from './cron.js'
import { RUN_BUCKETS, SEMVER_RE, MODEL_RE, FALLBACK_CHAIN_MAX } from './operator-health-facts.js'
import { commandLang, type CommandLang, type Tri } from './command-lang.js'

// LANGDECMD1221: the /status texts in the install's command language (command-lang.ts: de only for
// AGENT_TEXT_LANG=de, else Hungarian as before). hu is the original, en the source of de. The formatters
// (formatDuration, formatSpan, formatDayClock, ...) default to hu: queue-view.ts and main-model.ts still call
// them without a language and stay Hungarian.

// The block titles and row labels live in status-labels.ts (operator.ts reads them without this module).
export { STATUS_LABEL, statusLabel, huStatusLabel } from './status-labels.js'
import { statusLabel } from './status-labels.js'

export const NOT_MEASURABLE: Tri = { hu: 'nem mérhető', en: 'not measurable', de: 'nicht messbar' }

const S = {
  rowError: { hu: 'hiba', en: 'error', de: 'Fehler' },
  unknown: { hu: 'ismeretlen', en: 'unknown', de: 'unbekannt' },
  minAgo: { hu: (n: number) => `${n} perce`, en: (n: number) => `${n} min ago`, de: (n: number) => `vor ${n} Min.` },
  hoursAgo: { hu: (n: number) => `${n} órája`, en: (n: number) => `${n} h ago`, de: (n: number) => `vor ${n} Std.` },
  daysAgo: { hu: (n: number) => `${n} napja`, en: (n: number) => `${n} days ago`, de: (n: number) => `vor ${n} Tagen` },
  min: { hu: (n: number) => `${n} perc`, en: (n: number) => `${n} min`, de: (n: number) => `${n} Min.` },
  hours: { hu: (n: number) => `${n} óra`, en: (n: number) => `${n} h`, de: (n: number) => `${n} Std.` },
  days: { hu: (n: number) => `${n} nap`, en: (n: number) => `${n} days`, de: (n: number) => `${n} Tage` },
  runsEmpty: { hu: 'nincs adat (üres ablak)', en: 'no data (empty window)', de: 'keine Daten (leeres Zeitfenster)' },
  bucketOpen: { hu: 'nyitott', en: 'open', de: 'offen' },
  bucketNoOutcome: { hu: 'lezárt, kimenet nélkül', en: 'closed, no outcome', de: 'abgeschlossen, ohne Ergebnis' },
  runsDone: { hu: 'lefutott', en: 'done', de: 'gelaufen' },
  runsLost: { hu: 'elveszett', en: 'lost', de: 'verloren' },
  windowMissing: { hu: 'nincs ilyen ablak a leolvasásban', en: 'no such window in the reading', de: 'der Stand enthält dieses Zeitfenster nicht' },
  windowExpired: {
    hu: 'az ablak lejárt, azóta nincs új leolvasás',
    en: 'the window has expired, no new reading since',
    de: 'das Zeitfenster ist abgelaufen, seitdem gibt es keinen neuen Stand',
  },
  resets: { hu: 'nullázódik', en: 'resets', de: 'wird zurückgesetzt am' },
  quotaNoFile: { hu: 'nincs keret-leolvasás a store-ban', en: 'no quota reading in the store', de: 'kein Kontingentstand gespeichert' },
  quotaNoLimits: {
    hu: 'a leolvasásban nincs keret-adat (API kulcs?)',
    en: 'the reading has no quota data (API key?)',
    de: 'der Stand enthält keine Kontingentdaten (API-Schlüssel?)',
  },
  quotaUnreadable: { hu: 'a keret-fájl olvashatatlan', en: 'the quota file cannot be read', de: 'die Kontingent-Datei ist nicht lesbar' },
  quotaStale: {
    hu: (ago: string) => `elavult leolvasás, ${ago}`,
    en: (ago: string) => `stale reading, from ${ago}`,
    de: (ago: string) => `veralteter Stand (${ago})`,
  },
  planUnknown: {
    hu: 'a keret-leolvasás nem hordozza a csomag nevét',
    en: 'the quota reading does not carry the plan name',
    de: 'der Kontingentstand nennt den Tarif nicht',
  },
  noGit: { hu: ' (commit nem mérhető: nincs git)', en: ' (commit not measurable: no git)', de: ' (Commit nicht ermittelbar: kein git)' },
  noTmux: { hu: 'a tmux session nem található', en: 'the tmux session was not found', de: 'die tmux-Sitzung wurde nicht gefunden' },
  running: { hu: (ago: string) => `fut, ${ago}`, en: (ago: string) => `running, started ${ago}`, de: (ago: string) => `läuft, gestartet ${ago}` },
  measured: { hu: 'mérve', en: 'measured', de: 'gemessen' },
  noAssistant: { hu: 'nincs assistant-sor a transzkriptben', en: 'no assistant line in the transcript', de: 'keine Assistant-Zeile im Transkript' },
  configured: { hu: 'beállítva', en: 'configured', de: 'eingestellt' },
  differs: { hu: ' · ELTÉR a beállítottól', en: ' · DIFFERS from the configured one', de: ' · ABWEICHUNG von der Einstellung' },
  on: { hu: 'be', en: 'on', de: 'an' },
  off: { hu: 'ki', en: 'off', de: 'aus' },
  oauthEnv: { hu: 'OAuth token (env)', en: 'OAuth token (env)', de: 'OAuth-Token (env)' },
  apiKeyEnv: { hu: 'API kulcs (env)', en: 'API key (env)', de: 'API-Schlüssel (env)' },
  cliLogin: { hu: 'nincs env-token; a CLI saját bejelentkezése', en: 'no env token; the CLI\'s own login', de: 'kein Env-Token; eigene Anmeldung der CLI' },
  clearThreshold: { hu: (t: string) => `/clear küszöb ${t}`, en: (t: string) => `/clear threshold ${t}`, de: (t: string) => `/clear-Schwelle ${t}` },
  clearGateOff: { hu: '/clear gate kikapcsolva', en: '/clear gate off', de: '/clear-Gate aus' },
  noUsage: { hu: 'nincs usage a transzkriptben', en: 'no usage in the transcript', de: 'keine Verbrauchsdaten im Transkript' },
  noTranscript: { hu: 'nincs transzkript', en: 'no transcript', de: 'kein Transkript' },
  noUsage24h: { hu: 'nincs usage az utolsó 24 órában', en: 'no usage in the last 24 hours', de: 'keine Verbrauchsdaten in den letzten 24 Stunden' },
  cacheHits: { hu: (p: number) => `${p}% találat (24 óra)`, en: (p: number) => `${p}% hits (24 h)`, de: (p: number) => `${p} % Treffer (24 Std.)` },
  tgPatchNoState: {
    hu: 'nincs adat (a csatorna-indítás még nem futtatta a patchert; nem Telegram csatorna?)',
    en: 'no data (the channel start has not run the patcher yet; not a Telegram channel?)',
    de: 'keine Daten (der Kanalstart hat den Patcher noch nicht ausgeführt; kein Telegram-Kanal?)',
  },
  patchNoRoot: { hu: 'az állapotfájlban nincs cache-útvonal', en: 'the state file has no cache path', de: 'die Statusdatei enthält keinen Cache-Pfad' },
  tgNoPlugin: {
    hu: (root: string) => `nincs Telegram plugin a cache-ben (${root})`,
    en: (root: string) => `no Telegram plugin in the cache (${root})`,
    de: (root: string) => `kein Telegram-Plugin im Cache (${root})`,
  },
  patchNewVersion: {
    hu: 'új verzió, a következő csatorna-indításkor kerül rá',
    en: 'new version, it gets the patch at the next channel start',
    de: 'neue Version, wird beim nächsten Kanalstart gepatcht',
  },
  patchReplaced: { hu: 'a fájl az indítás óta cserélődött', en: 'the file was replaced since the start', de: 'die Datei wurde seit dem Start ersetzt' },
  missing: { hu: 'HIÁNYZIK', en: 'MISSING', de: 'FEHLT' },
  ok: { hu: 'rendben', en: 'ok', de: 'in Ordnung' },
  dcPatchNoState: {
    hu: 'nincs adat (a csatorna-indítás még nem futtatta a patchert; nem Discord csatorna?)',
    en: 'no data (the channel start has not run the patcher yet; not a Discord channel?)',
    de: 'keine Daten (der Kanalstart hat den Patcher noch nicht ausgeführt; kein Discord-Kanal?)',
  },
  dcOff: {
    hu: 'kikapcsolva (DISCORD_PLUGIN_EXT=off): a hivatalos plugin fut',
    en: 'off (DISCORD_PLUGIN_EXT=off): the official plugin runs',
    de: 'aus (DISCORD_PLUGIN_EXT=off): das offizielle Plugin läuft',
  },
  dcNoPlugin: { hu: 'nincs Discord plugin a cache-ben', en: 'no Discord plugin in the cache', de: 'kein Discord-Plugin im Cache' },
  fileUnreadable: { hu: 'a fájl nem olvasható', en: 'the file cannot be read', de: 'die Datei ist nicht lesbar' },
  dcUnknownVersion: {
    hu: 'ismeretlen plugin-verzió, a hivatalos fut',
    en: 'unknown plugin version, the official one runs',
    de: 'unbekannte Plugin-Version, das offizielle läuft',
  },
  dcExtMissing: {
    hu: 'a Marveen-kiegészítések (gazda-jóváhagyás, slash-parancsok, pótlás) nem futnak',
    en: 'the Marveen extensions (owner approval, slash commands, catch-up) do not run',
    de: 'die Marveen-Erweiterungen (Freigabe durch den Inhaber, Slash-Befehle, Nachholen) laufen nicht',
  },
  slashCount: {
    hu: (n: number) => `slash-parancsok: ${n}`,
    en: (n: number) => `slash commands: ${n}`,
    de: (n: number) => `Slash-Befehle: ${n}`,
  },
  slashNoList: { hu: 'slash-parancsok: nincs lista', en: 'slash commands: no list', de: 'Slash-Befehle: keine Liste' },
  noErrorLog: { hu: 'nincs hiba-napló fájl', en: 'no error log file', de: 'keine Fehlerprotokoll-Datei' },
  errorLogNew: {
    hu: (at: string) => `új bejegyzés, utolsó ${at}`,
    en: (at: string) => `new entry, last one ${at}`,
    de: (at: string) => `neuer Eintrag, zuletzt ${at}`,
  },
  errorLogQuiet: { hu: 'nincs új bejegyzés', en: 'no new entry', de: 'kein neuer Eintrag' },
  traffic: {
    hu: (i: string, o: string) => `bejövő ${i} · kimenő ${o}`,
    en: (i: string, o: string) => `in ${i} · out ${o}`,
    de: (i: string, o: string) => `eingehend ${i} · ausgehend ${o}`,
  },
  none: { hu: 'nincs', en: 'none', de: 'keine' },
  dcNoToken: {
    hu: 'nincs bot-token a Discord csatorna .env-jében',
    en: 'no bot token in the Discord channel\'s .env',
    de: 'kein Bot-Token in der .env des Discord-Kanals',
  },
  dcTokenShape: { hu: 'a token nem a szokott alakú', en: 'the token does not have the usual shape', de: 'das Token hat nicht die übliche Form' },
  dcBot: {
    hu: (bot: string, owner: string) => `Discord-bot ${bot} · gazda: ${owner}`,
    en: (bot: string, owner: string) => `Discord bot ${bot} · owner: ${owner}`,
    de: (bot: string, owner: string) => `Discord-Bot ${bot} · Inhaber: ${owner}`,
  },
  noDcOwner: { hu: 'nincs DISCORD_OWNER_USER_ID', en: 'no DISCORD_OWNER_USER_ID', de: 'DISCORD_OWNER_USER_ID fehlt' },
  dcCmdsOn: {
    hu: 'engedélyezve a gazdának, a bot DM-jében (Discordról csak az olvasó parancsok)',
    en: 'enabled for the owner, in the bot\'s DM (from Discord, the read commands only)',
    de: 'für den Inhaber freigeschaltet, in der DM des Bots (von Discord aus nur die lesenden Befehle)',
  },
  dcCmdsOff: {
    hu: 'kikapcsolva: nincs DISCORD_OWNER_USER_ID (a dashboardon állítható)',
    en: 'off: no DISCORD_OWNER_USER_ID (you can set it on the dashboard)',
    de: 'aus: DISCORD_OWNER_USER_ID fehlt (im Dashboard einstellbar)',
  },
  shippedDefault: { hu: 'szállított alapérték', en: 'shipped default', de: 'mitgelieferter Standardwert' },
  tooManyFiles: { hu: 'túl sok fájl a méréshez', en: 'too many files to measure', de: 'zu viele Dateien für die Messung' },
  statError: { hu: 'stat hiba', en: 'stat error', de: 'stat-Fehler' },
  storage: {
    hu: (db: string, store: string, free: string) => `DB ${db} · store ${store} · szabad ${free}`,
    en: (db: string, store: string, free: string) => `DB ${db} · store ${store} · free ${free}`,
    de: (db: string, store: string, free: string) => `DB ${db} · Store ${store} · frei ${free}`,
  },
  nextNone: { hu: 'nincs engedélyezett feladat', en: 'no enabled task', de: 'keine eingeschaltete Aufgabe' },
  tgNoToken: { hu: 'nincs bot-token a csatorna .env-jében', en: 'no bot token in the channel\'s .env', de: 'kein Bot-Token in der .env des Kanals' },
  botNameUnknown: { hu: 'a bot neve még nincs lekérdezve', en: 'the bot\'s name has not been fetched yet', de: 'der Name des Bots wurde noch nicht abgefragt' },
  ownerChat: {
    hu: (bot: string, chat: string) => `${bot} · tulajdonos chat: ${chat}`,
    en: (bot: string, chat: string) => `${bot} · owner chat: ${chat}`,
    de: (bot: string, chat: string) => `${bot} · Chat des Inhabers: ${chat}`,
  },
  noAllowedChat: { hu: 'nincs ALLOWED_CHAT_ID', en: 'no ALLOWED_CHAT_ID', de: 'ALLOWED_CHAT_ID fehlt' },
  ownerKnown: { hu: 'engedélyezve (a gazda azonosítva)', en: 'enabled (owner identified)', de: 'freigeschaltet (Inhaber erkannt)' },
  gromzoLink: {
    hu: 'Gromzo, a fő ágens és a gazda titkosított beszélgetése', en: 'Gromzo, the encrypted chat of the main agent and the owner',
    de: 'Gromzo, der verschlüsselte Chat zwischen Hauptagent und Inhaber',
  },
  gromzoNoLoop: {
    hu: 'ebben a folyamatban nem fut a várakozó kör', en: 'the round that waits for commands does not run in this process',
    de: 'die Schleife, die auf Befehle wartet, läuft in diesem Prozess nicht',
  },
  noPairedOwner: { hu: 'nincs párosított gazda', en: 'no paired owner', de: 'kein gekoppelter Inhaber' },
}

/** LANGDECMD1221: the /status texts (exported for the language tests). */
export const STATUS_TEXT = S

// The plugin patches' label and fallback in en and de, by patch name; the Hungarian stays on the patch itself
// (ALL_PLUGIN_PATCHES, which the operator page's texts are pinned to).
export const PATCH_TEXT: Readonly<Record<string, { en: [string, string]; de: [string, string] }>> = {
  d4: { en: ['', '/status and /help are the plugin\'s own answer'], de: ['', '/status und /help beantwortet das Plugin selbst'] },
  fwd: {
    en: [' (forward marker)', 'a forwarded command runs as if you had typed it'],
    de: [' (Weiterleitungsmarker)', 'ein weitergeleiteter Befehl läuft wie ein getippter'],
  },
  evid: {
    en: [' (inbound log)', 'the write commands (/model, /context clear, custom commands) do not run: there is nothing to check them against'],
    de: [' (Eingangsprotokoll)', 'die ändernden Befehle (/model, /context clear, eigene Befehle) laufen nicht, weil es nichts gibt, womit sie sich prüfen lassen'],
  },
  quote: {
    en: [' (quote excerpt)', 'when you reply with a quote, the quoted part does not reach the agent'],
    de: [' (Zitatausschnitt)', 'bei einer Antwort mit Zitat kommt der zitierte Teil nicht beim Agenten an'],
  },
  silent: {
    en: [' (silent reply)', 'every reply arrives with sound, the status messages too'],
    de: [' (lautlose Antwort)', 'jede Antwort kommt mit Ton, auch die Statusmeldungen'],
  },
  kbd: {
    en: [' (reply buttons)', 'questions go out without buttons, the answer comes as a letter'],
    de: [' (Antwort-Buttons)', 'Fragen gehen ohne Buttons raus, die Antwort kommt als Buchstabe'],
  },
  pairtext: {
    en: [' (pairing text)', 'when pairing, the bot points to Claude Code, but the approval is on the dashboard'],
    de: [' (Kopplungstext)', 'beim Koppeln verweist der Bot auf Claude Code, die Freigabe liegt aber im Dashboard'],
  },
  invitetext: {
    en: [' (invite text)', 'the invite link lets no one in (the monitor approves only someone who comes with its own token); the pairing code on the dashboard still works'],
    de: [' (Einladungstext)', 'der Einladungslink lässt niemanden herein (der Monitor lässt nur herein, wer das Token des Monitors hat); der Kopplungscode im Dashboard funktioniert weiter'],
  },
  invis: {
    en: [' (invisible characters)', 'invisible characters stay in the incoming text, and the model sees them'],
    de: [' (unsichtbare Zeichen)', 'unsichtbare Zeichen bleiben im eingehenden Text, und das Modell sieht sie'],
  },
  permapprovers: {
    en: [' (approvers)', 'every paired user gets the permission requests and can answer them'],
    de: [' (Freigabeberechtigte)', 'jeder gekoppelte Nutzer bekommt die Berechtigungsanfragen und kann sie beantworten'],
  },
  topics: {
    en: [' (topics)', 'the reply and the typing indicator go outside the topic instead of into it'],
    de: [' (Themen)', 'Antwort und Tippanzeige landen nicht im Thema, sondern außerhalb'],
  },
  react: {
    en: [' (reactions)', 'reactions do not reach the agent'],
    de: [' (Reaktionen)', 'Reaktionen kommen beim Agenten nicht an'],
  },
}

function patchText(p: { name: string; label: string; fallback: string }, lang: CommandLang): { label: string; fallback: string } {
  if (lang === 'hu') return { label: p.label, fallback: p.fallback }
  const t = PATCH_TEXT[p.name]?.[lang]
  return t ? { label: t[0], fallback: t[1] } : { label: p.label, fallback: p.fallback }
}

const execFileAsync = promisify(execFile)

/**
 * OPSERVERTEXTEN1208 (Samu 92411 (A)): what a row measured, as a closed code and plain params, from the SAME
 * measurement as its Hungarian text. The operator page translates it; /status keeps the text. A param is a number
 * (a time in ms, a span in seconds, a whole percent), a boolean, null, a short identifier or a list of short
 * identifiers (Samu 92468): never free text (a path, an error message, an account name).
 */
export type HealthParam = string | number | boolean | null | string[] | number[]
export interface HealthFact {
  code: string
  params?: Record<string, HealthParam>
}

export interface StatusRow {
  label: string
  /** null only when the collector threw; see `error`. */
  value: string | null
  source: string
  error?: string
  /** See HealthFact; absent on a row whose collector gives text only. */
  fact?: HealthFact
}

/** A collector's answer: the text alone, or the text with what it measured (a branch without a fact says so). */
export type Measured = { text: string; fact?: HealthFact }
export type Collected = string | Measured

export interface StatusBlock {
  title: string
  rows: StatusRow[]
  /** See `formatSystemStatus`: the block is dropped, not just its rows blanked. */
  hideIfAllUnmeasurable?: boolean
}

export interface SystemStatus {
  generatedAt: number
  blocks: StatusBlock[]
}

export interface RowCollector {
  label: string
  source: string
  collect: () => Collected | Promise<Collected>
}

export interface BlockSpec {
  title: string
  rows: RowCollector[]
  /** See `formatSystemStatus`. */
  hideIfAllUnmeasurable?: boolean
}

export function notMeasurable(reason: string, lang: CommandLang = 'hu'): string {
  return `${NOT_MEASURABLE[lang]} (${reason})`
}

// Run every collector, isolating failures per row.
export async function runCollectors(specs: BlockSpec[], now = Date.now()): Promise<SystemStatus> {
  const blocks = await Promise.all(specs.map(async (b) => ({
    title: b.title,
    hideIfAllUnmeasurable: b.hideIfAllUnmeasurable,
    rows: await Promise.all(b.rows.map(async (r): Promise<StatusRow> => {
      try {
        const got = await r.collect()
        return typeof got === 'string'
          ? { label: r.label, value: got, source: r.source }
          : got.fact
            ? { label: r.label, value: got.text, source: r.source, fact: got.fact }
            : { label: r.label, value: got.text, source: r.source }
      } catch (err) {
        return { label: r.label, value: null, source: r.source, error: err instanceof Error ? err.message : String(err) }
      }
    })),
  })))
  return { generatedAt: now, blocks }
}

// ELSOKOR922 Phase 7 A-smoke, tulajdonosi visszajelzés (2026-09-22): a
// fejléc-elv szerint alapból egy nem mérhető SOR a helyén marad ("egy eltűnt
// sor úgy nézne ki, mintha nincs mit jelenteni"), de a KERET blokk a
// legtöbb (headless szerver-) telepítésen MINDHÁROM sorára ugyanazt a
// "nem mérhető"-t adja, állandóan -- itt a három ismételt sor maga a zaj,
// nem egy eltűnő jel. `hideIfAllUnmeasurable` ezért a BLOKKOT dobja, nem a
// sort: csak akkor, ha MINDEN sora "nem mérhető (" (egy valódi hiba -- null
// value -- NEM számít annak, az marad, mert az tényleg jel).
// LANGDECMD1221: the "not measurable" prefix of every language counts; the error word follows `lang`.
export function formatSystemStatus(status: SystemStatus, extraRows: Record<string, StatusRow[]> = {}, lang: CommandLang = 'hu'): string {
  const out: string[] = []
  const unmeasurable = (v: string | null) => v !== null && Object.values(NOT_MEASURABLE).some(w => v.startsWith(`${w} (`))
  for (const b of status.blocks) {
    const rows = [...b.rows, ...(extraRows[b.title] ?? [])]
    if (b.hideIfAllUnmeasurable && rows.every(r => unmeasurable(r.value))) continue
    if (out.length) out.push('')
    out.push(b.title)
    for (const r of rows) {
      out.push(`${r.label}: ${r.value ?? `${S.rowError[lang]} (${r.error ?? S.unknown[lang]})`}`)
    }
  }
  return out.join('\n')
}

// ---- pure helpers (exported for tests) --------------------------------------

export const LOCALE: Tri = { hu: 'hu-HU', en: 'en-GB', de: 'de-DE' }

export function formatClock(ms: number, tz: string = APP_TZ, lang: CommandLang = 'hu'): string {
  return new Intl.DateTimeFormat(LOCALE[lang], { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms))
}

export function formatDayClock(ms: number, tz: string = APP_TZ, lang: CommandLang = 'hu'): string {
  return new Intl.DateTimeFormat(LOCALE[lang], { timeZone: tz, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms))
}

export function formatDuration(sec: number, lang: CommandLang = 'hu'): string {
  if (sec < 0) sec = 0
  if (sec < 3600) return S.minAgo[lang](Math.floor(sec / 60))
  if (sec < 48 * 3600) return S.hoursAgo[lang](Math.floor(sec / 3600))
  return S.daysAgo[lang](Math.floor(sec / 86400))
}

// A span without the "ago" suffix: "12 perc", "3 óra", "2 nap".
export function formatSpan(sec: number, lang: CommandLang = 'hu'): string {
  if (sec < 0) sec = 0
  if (sec < 3600) return S.min[lang](Math.floor(sec / 60))
  if (sec < 48 * 3600) return S.hours[lang](Math.floor(sec / 3600))
  return S.days[lang](Math.floor(sec / 86400))
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}m`
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`
  return String(n)
}

// Measured ids differ in detail per model (claude-opus-5 undated,
// claude-haiku-4-5-20251001 dated) and the configured one may carry a `[1m]`
// suffix. Compare normalized, PRINT raw (CMD920 3.3).
export function normalizeModelId(id: string): string {
  return id.trim().replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '')
}

export function modelsDiffer(configured: string, measured: string): boolean {
  return normalizeModelId(configured) !== normalizeModelId(measured)
}

export interface TaskRunRow {
  status: string
  outcome: string | null
  completed_at: number | null
}

// task_runs broken down by how the run ENDED (utemezo-egeszseg-meres rule 1):
// a dispatched run is counted by its outcome, an undispatched one by its own
// status. skipped-precheck stays apart from skipped. Empty window -> "nincs
// adat", never "0 hiba".
export function summarizeTaskRuns(rows: TaskRunRow[], lang: CommandLang = commandLang()): string {
  return taskRunsMeasure(rows, lang).text
}

// The run buckets' names as the fact carries them; the two Hungarian bucket names get a plain id.
const RUN_BUCKET_ID: Readonly<Record<string, string>> = { 'nyitott': 'open', 'lezárt, kimenet nélkül': 'closed_no_outcome' }

// ÜTEMEZŐ / Körök. The outcome and status names come from the DB (a free TEXT column): a name outside the page's
// closed list gives no fact at all, never a raw name in one (Samu 92468 #2, Dani 92470).
export function taskRunsMeasure(rows: TaskRunRow[], lang: CommandLang = commandLang()): Measured {
  if (rows.length === 0) return { text: S.runsEmpty[lang], fact: { code: 'runs_empty' } }
  const buckets = new Map<string, number>()
  const add = (k: string) => buckets.set(k, (buckets.get(k) ?? 0) + 1)
  for (const r of rows) {
    if (r.status === 'fired' || r.status === 'fired_late') {
      if (r.completed_at === null) add('nyitott')
      else add(r.outcome ?? 'lezárt, kimenet nélkül')
    } else {
      add(r.status)
    }
  }
  const done = buckets.get('done') ?? 0
  buckets.delete('done')
  const lost = (buckets.get('lost') ?? 0) + (buckets.get('lost-giveup') ?? 0)
  buckets.delete('lost')
  buckets.delete('lost-giveup')
  // The two own bucket names are keyed in Hungarian (RUN_BUCKET_ID) and said in `lang`; a DB name stays as it is.
  const bucketText = (k: string) => k === 'nyitott' ? S.bucketOpen[lang] : k === 'lezárt, kimenet nélkül' ? S.bucketNoOutcome[lang] : k
  const parts = [`${S.runsDone[lang]} ${done}`]
  const other: string[] = []
  const otherN: number[] = []
  for (const [k, n] of [...buckets.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    parts.push(`${bucketText(k)} ${n}`)
    other.push(RUN_BUCKET_ID[k] ?? k)
    otherN.push(n)
  }
  parts.push(`${S.runsLost[lang]} ${lost}`)
  const text = parts.join(' · ')
  if (!other.every(k => (RUN_BUCKETS as readonly string[]).includes(k))) return { text }
  return { text, fact: { code: 'runs', params: { done, lost, other, other_n: otherN } } }
}

// Cache hit ratio over a fixed window (CMD920 open question 2: last 24 h):
// cache_read / (input + cache_read + cache_creation) of the assistant turns.
export function cacheHitRatio(lines: string[], sinceMs: number): number | null {
  let read = 0
  let total = 0
  for (const line of lines) {
    if (!line.includes('"usage"')) continue
    try {
      const e = JSON.parse(line)
      const ts = typeof e?.timestamp === 'string' ? Date.parse(e.timestamp) : NaN
      if (!Number.isFinite(ts) || ts < sinceMs) continue
      const u = e?.message?.usage
      if (!u || typeof u !== 'object') continue
      const inp = Number(u.input_tokens) || 0
      const cr = Number(u.cache_read_input_tokens) || 0
      const cc = Number(u.cache_creation_input_tokens) || 0
      read += cr
      total += inp + cr + cc
    } catch { /* malformed line */ }
  }
  return total > 0 ? read / total : null
}

// KERET / 5 órás and Heti: one window of one reading (OPSERVERTEXTEN1208 part 2: text and fact together).
function quotaWindowMeasure(w: QuotaWindow | null, lang: CommandLang): Measured {
  if (!w) return { text: notMeasurable(S.windowMissing[lang], lang), fact: { code: 'quota_window_missing' } }
  if (w.expired) return { text: notMeasurable(S.windowExpired[lang], lang), fact: { code: 'quota_window_expired' } }
  const reset = w.resetsAt !== null ? ` · ${S.resets[lang]} ${formatDayClock(w.resetsAt * 1000, undefined, lang)}` : ''
  const percent = Math.round(w.usedPercentage)
  return {
    text: `${percent}%${reset}`,
    fact: { code: 'quota', params: { percent, resets_at: w.resetsAt !== null ? Math.round(w.resetsAt * 1000) : null } },
  }
}

export function quotaMeasure(q: QuotaSnapshot, lang: CommandLang = commandLang()): { fiveHour: Measured; sevenDay: Measured } {
  if (q.status === 'missing') {
    const reason = q.reason === 'no-file' ? 'no-file' : q.reason === 'no-rate-limits' ? 'no-rate-limits' : 'unreadable'
    const why = reason === 'no-file' ? S.quotaNoFile[lang]
      : reason === 'no-rate-limits' ? S.quotaNoLimits[lang]
        : S.quotaUnreadable[lang]
    const m: Measured = { text: notMeasurable(why, lang), fact: { code: 'quota_missing', params: { reason } } }
    return { fiveHour: m, sevenDay: m }
  }
  if (q.status === 'stale') {
    const age = Math.max(0, Math.floor(q.ageSec ?? 0))
    const m: Measured = { text: notMeasurable(S.quotaStale[lang](formatDuration(age, lang)), lang), fact: { code: 'quota_stale', params: { age_s: age } } }
    return { fiveHour: m, sevenDay: m }
  }
  return { fiveHour: quotaWindowMeasure(q.fiveHour, lang), sevenDay: quotaWindowMeasure(q.sevenDay, lang) }
}

export function formatQuota(q: QuotaSnapshot, lang: CommandLang = commandLang()): { fiveHour: string; sevenDay: string } {
  const m = quotaMeasure(q, lang)
  return { fiveHour: m.fiveHour.text, sevenDay: m.sevenDay.text }
}

// KERET / Előfizetés: the reading never names the plan.
export function planMeasure(lang: CommandLang = commandLang()): Measured {
  return { text: notMeasurable(S.planUnknown[lang], lang), fact: { code: 'plan_unknown' } }
}

// ---- row measurements: the text and the fact from ONE input (OPSERVERTEXTEN1208 part 2, Samu 92411 #1) ----------
// Each takes what its collector read and returns both; the collectors below only read. A branch that returns no
// fact is listed in operator-health-coverage.test.ts: the operator page shows its own fixed line there.

// MARVEEN / Verzió. gitLine is `git log -1 --format=%h, %cs`, or null when git did not answer.
export function versionMeasure(version: string | undefined, gitLine: string | null, lang: CommandLang = commandLang()): Measured {
  const text = `${version ?? '?'}${gitLine === null ? S.noGit[lang] : ` (${gitLine})`}`
  if (gitLine === null) return { text, fact: { code: 'version', params: { version: version ?? '?', commit: null, date: null } } }
  const m = /^([0-9a-f]{7,12}), (\d{4}-\d{2}-\d{2})$/.exec(gitLine)
  if (!m) return { text }
  return { text, fact: { code: 'version', params: { version: version ?? '?', commit: m[1]!, date: m[2]! } } }
}

// MARVEEN / Fő session (since = tmux session_created, s) and Dashboard (the process uptime, s).
export function sessionMeasure(since: number | null, nowSec: number, lang: CommandLang = commandLang()): Measured {
  if (since === null) return { text: notMeasurable(S.noTmux[lang], lang), fact: { code: 'session_missing' } }
  return runningMeasure(nowSec - since, lang)
}
export function runningMeasure(sec: number, lang: CommandLang = commandLang()): Measured {
  const s = Math.max(0, Math.floor(sec))
  return { text: S.running[lang](formatDuration(s, lang)), fact: { code: 'running_for', params: { seconds: s } } }
}

// MARVEEN / Modell.
export function modelMeasure(measured: string | null, conf: { model: string; source: string; key: ModelSourceKey }, lang: CommandLang = commandLang()): Measured {
  const differs = measured !== null && modelsDiffer(conf.model, measured)
  const m = measured ? `${measured} (${S.measured[lang]})` : notMeasurable(S.noAssistant[lang], lang)
  return {
    text: `${m} · ${S.configured[lang]} ${conf.model} (${conf.source})${differs ? S.differs[lang] : ''}`,
    fact: {
      code: 'model',
      params: {
        // A provider id outside the model shape (router, openrouter, ollama...) stays in the sentence only.
        measured: measured && MODEL_RE.test(measured) ? measured : null,
        measured_other: !!measured && !MODEL_RE.test(measured),
        configured: conf.model, source: conf.key, differs,
      },
    },
  }
}

// MARVEEN / Fallback.
// The stored chain may hold any non-empty string: the entries outside the model shape go out only as a count.
export function fallbackMeasure(cfg: { enabled: boolean; chain: string[] }, lang: CommandLang = commandLang()): Measured {
  const text = `${cfg.enabled ? S.on[lang] : S.off[lang]} · ${cfg.chain.join(' -> ')}`
  if (cfg.chain.length > FALLBACK_CHAIN_MAX) return { text }
  const chain = cfg.chain.filter(m => MODEL_RE.test(m))
  return { text, fact: { code: 'fallback', params: { enabled: cfg.enabled, chain, hidden: cfg.chain.length - chain.length } } }
}

// MARVEEN / Auth.
export type AuthMode = 'oauth_env' | 'api_key_env' | 'cli_login'
export function authMeasure(mode: AuthMode, lang: CommandLang = commandLang()): Measured {
  const text = mode === 'oauth_env' ? S.oauthEnv[lang]
    : mode === 'api_key_env' ? S.apiKeyEnv[lang]
      : notMeasurable(S.cliLogin[lang], lang)
  return { text, fact: { code: 'auth', params: { mode } } }
}

// MARVEEN / Kontextus.
export function contextMeasure(tokens: number | null, gate: { enabled: boolean; thresholdTokens: number }, lang: CommandLang = commandLang()): Measured {
  const clear = gate.enabled ? S.clearThreshold[lang](formatTokens(gate.thresholdTokens)) : S.clearGateOff[lang]
  return {
    text: `${tokens === null ? notMeasurable(S.noUsage[lang], lang) : formatTokens(tokens)} · ${clear}`,
    fact: { code: 'context', params: { tokens, gate: gate.enabled, threshold: gate.enabled ? gate.thresholdTokens : null } },
  }
}

// MARVEEN / Cache. hasTranscript false: no transcript file; ratio null: no usage in the window.
export function cacheMeasure(hasTranscript: boolean, ratio: number | null, lang: CommandLang = commandLang()): Measured {
  if (!hasTranscript) return { text: notMeasurable(S.noTranscript[lang], lang), fact: { code: 'cache_no_transcript' } }
  if (ratio === null) return { text: notMeasurable(S.noUsage24h[lang], lang), fact: { code: 'cache_no_usage' } }
  const percent = Math.round(ratio * 100)
  return { text: S.cacheHits[lang](percent), fact: { code: 'cache', params: { percent } } }
}

// ---- the live collectors ----------------------------------------------------

// Telegram plugin patch (scripts/patch-telegram-plugin.py, review on #1529):
// when it is missing, the plugin answers /status and /help itself, and that
// fallback must not be silent. Measured now, not only at channel start: the
// state file names the cache the last start patched and why a file failed;
// each cached version's server.ts is re-read for the marker, so a plugin
// version that arrived after the start shows up too.
export const PLUGIN_PATCH_MARKER = 'MARVEEN-PATCH(elsokor922-d4)'
// The independent patches, each with what the owner loses without it.
const PLUGIN_PATCHES = [
  { name: 'd4', marker: PLUGIN_PATCH_MARKER, label: '', fallback: 'a /status és a /help a plugin saját válasza' },
  { name: 'fwd', marker: 'MARVEEN-PATCH(elsokor922-fwd)', label: ' (továbbítás-jelölő)', fallback: 'egy továbbított parancs úgy fut, mint a begépelt' },
  { name: 'evid', marker: 'MARVEEN-PATCH(cmd920-evid)', label: ' (bejövő-napló)', fallback: 'az író parancsok (/model, /context clear, saját parancsok) nem futnak, nincs mihez ellenőrizni őket' },
  { name: 'quote', marker: 'MARVEEN-PATCH(quote1101)', label: ' (idézet-részlet)', fallback: 'egy idézett válasznál az idézett részlet nem jut el az ágenshez' },
  { name: 'silent', marker: 'MARVEEN-PATCH(tgsilent)', label: ' (hangtalan válasz)', fallback: 'minden válasz hanggal érkezik, a státuszüzenetek is' },
  { name: 'kbd', marker: 'MARVEEN-PATCH(c67f5f34-kbd)', label: ' (válaszgombok)', fallback: 'a kérdések gomb nélkül mennek ki, a válasz betűvel jön' },
  { name: 'pairtext', marker: 'MARVEEN-PATCH(pairtext)', label: ' (párosítás-szöveg)', fallback: 'a párosításnál a bot Claude Code-ot mond, a jóváhagyás viszont a dashboardon van' },
  { name: 'invitetext', marker: 'MARVEEN-PATCH(invitetext)', label: ' (meghívó-szöveg)', fallback: 'a meghívó link senkit nem enged be (a monitor csak a saját tokennel érkezőt hagyja jóvá), marad a dashboardos párosító kód' },
  { name: 'invis', marker: 'MARVEEN-PATCH(invis1024)', label: ' (láthatatlan karakterek)', fallback: 'a bejövő szövegben maradnak a láthatatlan karakterek, a modell látja őket' },
  { name: 'permapprovers', marker: 'MARVEEN-PATCH(permapprovers-1130)', label: ' (jóváhagyók)', fallback: 'minden párosított felhasználó megkapja és megválaszolhatja az engedélykéréseket' },
]
// Switchable (TELEGRAM_TOPICS_ENABLED): expected only when the last channel
// start ran with the switch on, which the state file records.
const TOPICS_PLUGIN_PATCH = { name: 'topics', marker: 'MARVEEN-PATCH(tgtopics)', label: ' (témák)', fallback: 'a válasz és a gépelés-jelzés nem a témába megy, hanem a témán kívülre' }
// Switchable the same way (TELEGRAM_REACTIONS_ENABLED).
const REACT_PLUGIN_PATCH = { name: 'react', marker: 'MARVEEN-PATCH(tgreact1119)', label: ' (reakciók)', fallback: 'a reakciók nem jutnak el az ügynökhöz' }
/** Every patch the row may name, for the test that pins the operator page's texts to these (OPSERVERTEXTEN1208). */
export const ALL_PLUGIN_PATCHES: ReadonlyArray<{ name: string; marker: string; label: string; fallback: string }> = [...PLUGIN_PATCHES, TOPICS_PLUGIN_PATCH, REACT_PLUGIN_PATCH]

export function telegramPluginPatchStatus(stateFile = join(STORE_DIR, 'telegram-plugin-patch.json'), lang: CommandLang = commandLang()): string {
  return telegramPluginPatchMeasure(stateFile, lang).text
}

// CSATORNA / Telegram plugin-patch. The fact names the missing patches only: the cache path, the versions'
// reasons and the patcher's recorded status stay in the /status sentence (free text).
export function telegramPluginPatchMeasure(stateFile = join(STORE_DIR, 'telegram-plugin-patch.json'), lang: CommandLang = commandLang()): Measured {
  if (!existsSync(stateFile)) return { text: S.tgPatchNoState[lang], fact: { code: 'patch_no_state' } }
  const state = JSON.parse(readFileSync(stateFile, 'utf-8')) as {
    root?: string
    topics?: string
    reactions?: string
    files?: Array<{ version: string; status: string; patches?: Record<string, string> }>
  }
  if (!state.root) return { text: notMeasurable(S.patchNoRoot[lang], lang), fact: { code: 'patch_no_root' } }
  const base = join(state.root, 'claude-plugins-official', 'telegram')
  const versions = existsSync(base) ? readdirSync(base).filter(v => existsSync(join(base, v, 'server.ts'))).sort() : []
  if (versions.length === 0) return { text: S.tgNoPlugin[lang](state.root), fact: { code: 'patch_no_plugin' } }
  const texts = new Map(versions.map(v => [v, readFileSync(join(base, v, 'server.ts'), 'utf-8')]))
  const lines: string[] = []
  const missingPatches: string[] = []
  const expected = [...PLUGIN_PATCHES, ...(state.topics === 'on' ? [TOPICS_PLUGIN_PATCH] : []),
    ...(state.reactions === 'on' ? [REACT_PLUGIN_PATCH] : [])]
  for (const p of expected) {
    const missing: string[] = []
    for (const v of versions) {
      if (texts.get(v)!.includes(p.marker)) continue
      const file = state.files?.find(f => f.version === v)
      const recorded = file ? (file.patches?.[p.name] ?? file.status) : undefined
      const why = !recorded ? S.patchNewVersion[lang]
        : recorded === 'patched' || recorded === 'already' ? S.patchReplaced[lang]
        : recorded
      missing.push(`${v} (${why})`)
    }
    if (missing.length) {
      const t = patchText(p, lang)
      lines.push(`${S.missing[lang]}${t.label}: ${missing.join(', ')} · ${t.fallback}`)
      missingPatches.push(p.name)
    }
  }
  if (lines.length === 0) {
    const text = `${S.ok[lang]} (${versions.join(', ')})`
    // A cache folder name that is not a version gives no fact (it would be free text in one).
    return versions.every(v => SEMVER_RE.test(v)) ? { text, fact: { code: 'patch_ok', params: { versions } } } : { text }
  }
  return { text: lines.join('; '), fact: { code: 'patch_missing', params: { patches: missingPatches } } }
}

// The channel a command came from (CommandContext.channel). Unknown = 'telegram': the CSATORNA block as before.
export type StatusChannel = 'telegram' | 'discord' | 'gromzo'

// Discord plugin overlay (scripts/patch-discord-plugin.py, DCEXT1111): the state the last channel start recorded,
// and each recorded server.ts re-read for the overlay's marker, so a plugin file replaced since then shows up.
export const DISCORD_OVERLAY_MARKER = 'MARVEEN-EXT'

export function discordPluginPatchStatus(stateFile = join(STORE_DIR, 'discord-plugin-patch.json'), lang: CommandLang = commandLang()): string {
  if (!existsSync(stateFile)) return S.dcPatchNoState[lang]
  const state = JSON.parse(readFileSync(stateFile, 'utf-8')) as {
    mode?: string
    slash_commands?: number | null
    files?: Array<{ version: string; path: string; status: string }>
  }
  if (state.mode === 'off') return S.dcOff[lang]
  const files = state.files ?? []
  if (files.length === 0) return S.dcNoPlugin[lang]
  const missing: string[] = []
  for (const f of files) {
    let text = ''
    try { text = readFileSync(f.path, 'utf-8') } catch { missing.push(`${f.version} (${S.fileUnreadable[lang]})`); continue }
    if (text.includes(DISCORD_OVERLAY_MARKER)) continue
    const why = f.status === 'unknown' ? S.dcUnknownVersion[lang]
      : f.status === 'overlaid' || f.status === 'upgraded' || f.status === 'already' ? S.patchReplaced[lang]
      : f.status
    missing.push(`${f.version} (${why})`)
  }
  if (missing.length) return `${S.missing[lang]}: ${missing.join(', ')} · ${S.dcExtMissing[lang]}`
  const slash = typeof state.slash_commands === 'number' ? S.slashCount[lang](state.slash_commands) : S.slashNoList[lang]
  return `${S.ok[lang]} (${files.map(f => f.version).join(', ')}) · ${slash}`
}

// A Discord bot token starts with the bot's user id, base64-encoded: the bot is named without a network call.
export function discordBotIdFromToken(token: string): string | null {
  const first = token.split('.')[0] ?? ''
  const id = Buffer.from(first, 'base64').toString('utf-8')
  return /^[1-9][0-9]{16,19}$/.test(id) ? id : null
}

function discordToken(): string | null {
  const envPath = join(channelStateDir('discord'), '.env')
  if (!existsSync(envPath)) return null
  const m = readFileSync(envPath, 'utf-8').match(/^DISCORD_BOT_TOKEN=(.+)$/m)
  return m?.[1]?.trim() || null
}

// CSATORNA / Hiba-napló. mtimeMs null: no error log file.
export function errorLogMeasure(mtimeMs: number | null, now: number, lang: CommandLang = commandLang()): Measured {
  if (mtimeMs === null) return { text: S.noErrorLog[lang], fact: { code: 'error_log_none' } }
  if (now - mtimeMs < 24 * 3600_000) {
    return { text: S.errorLogNew[lang](formatDayClock(mtimeMs, undefined, lang)), fact: { code: 'error_log_new', params: { at: Math.round(mtimeMs) } } }
  }
  return { text: S.errorLogQuiet[lang], fact: { code: 'error_log_quiet' } }
}

function errorLogRow(now: number, lang: CommandLang): BlockSpec['rows'][number] {
  return {
    label: statusLabel('Hiba-napló (24 óra)', lang), source: 'store/channels.error.log mtime',
    collect: () => {
      const f = join(STORE_DIR, 'channels.error.log')
      return errorLogMeasure(existsSync(f) ? statSync(f).mtimeMs : null, now, lang)
    },
  }
}

// CSATORNA / Forgalom: the newest in and out conversation_log rows (s or ms, as the column holds them).
export function trafficMeasure(lastIn: number | null, lastOut: number | null, lang: CommandLang = commandLang()): Measured {
  const at = (v: number | null) => v === null ? null : Math.round(msOf(v))
  const fmt = (v: number | null) => v === null ? S.none[lang] : formatDayClock(msOf(v), undefined, lang)
  return { text: S.traffic[lang](fmt(lastIn), fmt(lastOut)), fact: { code: 'traffic', params: { last_in: at(lastIn), last_out: at(lastOut) } } }
}

/** LANGDESYNC1225: what the round that waits for Gromzo commands last saw (exported for the language tests). */
export const GROMZO_STATE_TEXT = {
  idle: { hu: 'engedélyezve a gazdának, a fő ágens beszélgetésében', en: 'enabled for the owner, in the chat with the main agent', de: 'freigeschaltet für den Inhaber, im Chat mit dem Hauptagenten' },
  taken: { hu: 'engedélyezve a gazdának, a fő ágens beszélgetésében', en: 'enabled for the owner, in the chat with the main agent', de: 'freigeschaltet für den Inhaber, im Chat mit dem Hauptagenten' },
  busy: { hu: 'zavar: egy másik kapcsolat is vár a parancsokra', en: 'conflict: another connection is waiting for the commands too', de: 'Störung: Eine andere Verbindung wartet ebenfalls auf die Befehle' },
  unsupported: { hu: 'kikapcsolva: ez a marveen-mxd még nem ismeri a parancsokat', en: 'off: this marveen-mxd does not know the commands yet', de: 'aus: Dieser marveen-mxd kennt die Befehle noch nicht' },
  no_token: { hu: 'kikapcsolva: a marveen-mxd tokenje nem olvasható', en: 'off: the token of marveen-mxd cannot be read', de: 'aus: Das Token von marveen-mxd ist nicht lesbar' },
  untrusted: { hu: 'kikapcsolva: a marveen-mxd socketje nem másik felhasználóé', en: 'off: the socket of marveen-mxd does not belong to a different user', de: 'aus: Der Socket von marveen-mxd gehört keinem anderen Benutzer' },
  mxd_down: { hu: 'a marveen-mxd nem érhető el', en: 'marveen-mxd cannot be reached', de: 'marveen-mxd ist nicht erreichbar' },
  bad_reply: { hu: 'zavar: a marveen-mxd váratlan választ adott', en: 'fault: marveen-mxd gave an unexpected answer', de: 'Störung: marveen-mxd hat unerwartet geantwortet' },
} satisfies Record<GromzoRound, Tri>

// The CSATORNA block for a command that came from Gromzo (GSLASHCMD1222): the way this very answer took.
export function gromzoChannelBlock(now: number, lang: CommandLang = commandLang()): BlockSpec {
  const L = (hu: string) => statusLabel(hu, lang)
  return {
    title: L('CSATORNA'),
    rows: [
      { label: L('Kapcsolat'), source: 'marveen-mxd (dash.sock)', collect: () => S.gromzoLink[lang] },
      {
        label: L('Chat-parancsok'), source: 'a parancsokra váró kör utolsó állapota',
        collect: () => {
          const s = gromzoCommandsState()
          return s === null ? notMeasurable(S.gromzoNoLoop[lang], lang) : GROMZO_STATE_TEXT[s][lang]
        },
      },
      errorLogRow(now, lang),
    ],
  }
}

// The CSATORNA block for a command that came from Discord: the Discord bot, the Discord owner, the Discord traffic
// and the Discord plugin overlay, not the Telegram ones.
export function discordChannelBlock(now: number, lang: CommandLang = commandLang()): BlockSpec {
  const L = (hu: string) => statusLabel(hu, lang)
  return {
    title: L('CSATORNA'),
    rows: [
      {
        label: L('Párosítás'), source: 'channels/discord/.env (a token eleje a bot azonosítója)',
        collect: () => {
          const token = discordToken()
          if (!token) return notMeasurable(S.dcNoToken[lang], lang)
          const id = discordBotIdFromToken(token)
          return S.dcBot[lang](id ? `(id ${id})` : notMeasurable(S.dcTokenShape[lang], lang), readDiscordOwnerSetting() ?? notMeasurable(S.noDcOwner[lang], lang))
        },
      },
      {
        label: L('Chat-parancsok'), source: 'DISCORD_OWNER_USER_ID',
        collect: () => readDiscordOwnerSetting() ? S.dcCmdsOn[lang] : S.dcCmdsOff[lang],
      },
      {
        label: L('Forgalom'), source: 'conversation_log (Discord forrás és chatjei)',
        collect: () => {
          const db = getDb()
          const lastIn = (db.prepare(
            "SELECT MAX(created_at) AS last FROM conversation_log WHERE agent_id = ? AND direction = 'in' AND source = 'plugin:discord:discord'",
          ).get(MAIN_AGENT_ID) as { last: number | null }).last
          const lastOut = (db.prepare(
            "SELECT MAX(created_at) AS last FROM conversation_log WHERE agent_id = ? AND direction = 'out' AND chat_id IN (SELECT chat_id FROM conversation_log WHERE agent_id = ? AND source = 'plugin:discord:discord')",
          ).get(MAIN_AGENT_ID, MAIN_AGENT_ID) as { last: number | null }).last
          return trafficMeasure(lastIn, lastOut, lang)
        },
      },
      {
        label: L('Discord plugin-patch'), source: 'store/discord-plugin-patch.json, server.ts jelölő',
        collect: () => discordPluginPatchStatus(undefined, lang),
      },
      errorLogRow(now, lang),
    ],
  }
}

function newestTranscript(): string | null {
  const dir = projectsDirFor(PROJECT_ROOT, configDirFor(MAIN_AGENT_ID))
  if (!existsSync(dir)) return null
  const files = readdirSync(dir)
    .filter(f => f.endsWith('.jsonl'))
    .map(f => ({ f, m: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.m - a.m)
  return files.length ? join(dir, files[0].f) : null
}

export type ModelSourceKey = 'env' | 'settings' | 'default'
export function configuredModelWithSource(lang: CommandLang = commandLang()): { model: string; source: string; key: ModelSourceKey } {
  const model = readConfiguredMainModel(PROJECT_ROOT)
  const env = readEnvFile(['MAIN_AGENT_MODEL']).MAIN_AGENT_MODEL?.trim()
  if (env) return { model, source: '.env MAIN_AGENT_MODEL', key: 'env' }
  try {
    const parsed = JSON.parse(readFileSync(join(PROJECT_ROOT, '.claude', 'settings.json'), 'utf-8'))
    if (typeof parsed?.model === 'string' && parsed.model.trim()) return { model, source: '.claude/settings.json', key: 'settings' }
  } catch { /* fall through */ }
  return { model, source: S.shippedDefault[lang], key: 'default' }
}

function dirSizeBytes(dir: string, budget = { entries: 50_000 }, lang: CommandLang = 'hu'): number {
  let total = 0
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (--budget.entries < 0) throw new Error(S.tooManyFiles[lang])
    const p = join(dir, ent.name)
    if (ent.isDirectory()) total += dirSizeBytes(p, budget, lang)
    else if (ent.isFile()) total += statSync(p).size
  }
  return total
}

function mb(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  return `${Math.round(bytes / 1024 ** 2)} MB`
}

// RENDSZER / Claude Code: the first line of `claude --version`. Only a version-shaped answer gives a fact.
export function claudeVersionMeasure(line: string): Measured {
  const m = /^(\S+)(?: \(Claude Code\))?$/.exec(line)
  return m && SEMVER_RE.test(m[1]!) ? { text: line, fact: { code: 'claude_version', params: { version: m[1]! } } } : { text: line }
}

// RENDSZER / Tárhely. store is the store folder's size, or the reason it could not be summed: that reason stays in
// the /status sentence; the operator gets null (Dani 92470: the dirSizeBytes error can carry the store path).
export function storageMeasure(dbMb: number | null, store: { bytes: number } | { error: string }, freeBytes: number, lang: CommandLang = commandLang()): Measured {
  const storeText = 'bytes' in store ? mb(store.bytes) : notMeasurable(store.error, lang)
  return {
    text: S.storage[lang](dbMb === null ? notMeasurable(S.statError[lang], lang) : `${dbMb} MB`, storeText, mb(freeBytes)),
    fact: { code: 'storage', params: { db_mb: dbMb, store_bytes: 'bytes' in store ? store.bytes : null, free_bytes: freeBytes } },
  }
}

function msOf(v: number): number {
  return v > 1e12 ? v : v * 1000
}

export function liveBlockSpecs(now = Date.now(), channel: StatusChannel = 'telegram', lang: CommandLang = commandLang()): BlockSpec[] {
  const L = (hu: string) => statusLabel(hu, lang)
  return [
    {
      title: L('MARVEEN'),
      rows: [
        {
          label: L('Verzió'), source: 'package.json, git log -1',
          collect: async () => {
            const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf-8')) as { version?: string }
            let gitLine: string | null
            try {
              const { stdout } = await execFileAsync('git', ['-C', PROJECT_ROOT, 'log', '-1', '--format=%h, %cs'], { timeout: 5_000 })
              gitLine = stdout.trim()
            } catch {
              gitLine = null
            }
            return versionMeasure(pkg.version, gitLine, lang)
          },
        },
        {
          label: L('Fő session'), source: 'tmux #{session_created}',
          collect: () => sessionMeasure(getAgentRunningSince(MAIN_AGENT_ID, MAIN_CHANNELS_SESSION), Math.floor(now / 1000), lang),
        },
        {
          label: L('Dashboard'), source: 'process.uptime()',
          collect: () => runningMeasure(process.uptime(), lang),
        },
        {
          label: L('Modell'), source: 'transzkript (mérve), konfig-lánc (beállítva)',
          collect: () => modelMeasure(
            readActiveModelFromProjectDir(PROJECT_ROOT, undefined, configDirFor(MAIN_AGENT_ID)) || null,
            configuredModelWithSource(lang),
            lang,
          ),
        },
        {
          label: L('Fallback'), source: 'store/model-fallback.json',
          collect: () => fallbackMeasure(readModelFallbackConfig(), lang),
        },
        {
          label: L('Auth'), source: 'env',
          collect: () => {
            const env = readEnvFile(['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'])
            if (process.env.CLAUDE_CODE_OAUTH_TOKEN || env.CLAUDE_CODE_OAUTH_TOKEN) return authMeasure('oauth_env', lang)
            if (process.env.ANTHROPIC_API_KEY || env.ANTHROPIC_API_KEY) return authMeasure('api_key_env', lang)
            return authMeasure('cli_login', lang)
          },
        },
        {
          label: L('Kontextus'), source: 'transzkript usage, store/context-restart-gate.json',
          collect: () => contextMeasure(
            readContextTokensFromProjectDir(PROJECT_ROOT, configDirFor(MAIN_AGENT_ID)),
            readGateConfig(MAIN_AGENT_ID),
            lang,
          ),
        },
        {
          label: L('Cache'), source: 'transzkript usage, utolsó 24 óra',
          collect: () => {
            const file = newestTranscript()
            if (!file) return cacheMeasure(false, null, lang)
            return cacheMeasure(true, cacheHitRatio(readFileSync(file, 'utf-8').split('\n'), now - 24 * 3600_000), lang)
          },
        },
      ],
    },
    {
      title: L('KERET'),
      hideIfAllUnmeasurable: true,
      rows: (() => {
        const read = () => readQuotaSnapshot(
          join(STORE_DIR, '.claude-rate-limits.json'),
          Math.floor(now / 1000),
          Number(process.env.QUOTA_MAX_AGE_SEC) || DEFAULT_MAX_AGE_SEC,
        )
        return [
          { label: L('5 órás'), source: 'store/.claude-rate-limits.json', collect: () => quotaMeasure(read(), lang).fiveHour },
          { label: L('Heti'), source: 'store/.claude-rate-limits.json', collect: () => quotaMeasure(read(), lang).sevenDay },
          { label: L('Előfizetés'), source: '-', collect: () => planMeasure(lang) },
        ]
      })(),
    },
    {
      title: L('ÜTEMEZŐ (24 óra)'),
      rows: [
        {
          label: L('Körök'), source: 'task_runs, kimenet szerint',
          collect: () => {
            const rows = getDb().prepare(
              'SELECT status, outcome, completed_at FROM task_runs WHERE ts >= ?',
            ).all(now - 24 * 3600_000) as TaskRunRow[]
            return taskRunsMeasure(rows, lang)
          },
        },
        {
          label: L('Következő'), source: 'scheduled-tasks cron',
          collect: () => {
            let best: { name: string; at: number } | null = null
            for (const t of listScheduledTasks()) {
              if (!t.enabled) continue
              try {
                const at = computeNextRun(t.schedule) * 1000
                if (!best || at < best.at) best = { name: t.name, at }
              } catch { /* invalid cron: /jobs shows it */ }
            }
            return best ? `${best.name} ${formatDayClock(best.at, undefined, lang)}` : S.nextNone[lang]
          },
        },
      ],
    },
    channel === 'discord' ? discordChannelBlock(now, lang) : channel === 'gromzo' ? gromzoChannelBlock(now, lang) : {
      title: L('CSATORNA'),
      rows: [
        {
          // The plugin's own /status used to answer "Paired as ..."; the D-4
          // patch takes that handler out, so the pairing has to be measured
          // here or it disappears from the chat entirely (owner, 2026-09-23).
          label: L('Párosítás'), source: 'channels/telegram/.env + getMe cache',
          collect: () => {
            const cfg = readMarveenTelegramConfig()
            if (!cfg.hasTelegram) return notMeasurable(S.tgNoToken[lang], lang)
            const chat = resolveOwnerChatId()
            // The cache may or may not carry the leading @ -- normalise, never double it.
            const bot = cfg.botUsername ? `@${cfg.botUsername.replace(/^@+/, '')}` : notMeasurable(S.botNameUnknown[lang], lang)
            return S.ownerChat[lang](bot, chat ?? notMeasurable(S.noAllowedChat[lang], lang))
          },
        },
        {
          // OWNERAUTHGUESS1106 (Samu 71849): the owner works from the dashboard, so a switched-off command gate is
          // shown here, with where to set the owner.
          label: L('Chat-parancsok'), source: 'TELEGRAM_OWNER_USER_ID + ALLOWED_CHAT_ID + channels/telegram/access.json',
          collect: () => {
            const identity = resolveOwnerIdentity()
            return ownerUnsetNotice(identity, lang) ?? (identity.chatId ? S.ownerKnown[lang] : notMeasurable(S.noPairedOwner[lang], lang))
          },
        },
        {
          label: L('Forgalom'), source: 'conversation_log',
          collect: () => {
            const q = getDb().prepare(
              'SELECT direction, MAX(created_at) AS last FROM conversation_log WHERE agent_id = ? GROUP BY direction',
            ).all(MAIN_AGENT_ID) as Array<{ direction: string; last: number | null }>
            const get = (d: string) => q.find(r => r.direction === d)?.last ?? null
            return trafficMeasure(get('in'), get('out'), lang)
          },
        },
        {
          label: L('Telegram plugin-patch'), source: 'store/telegram-plugin-patch.json, server.ts jelölő',
          collect: () => telegramPluginPatchMeasure(undefined, lang),
        },
        errorLogRow(now, lang),
      ],
    },
    {
      title: L('RENDSZER'),
      rows: [
        {
          label: L('Claude Code'), source: 'claude --version',
          collect: async () => {
            const { stdout } = await execFileAsync(resolveFromPath('claude'), ['--version'], { timeout: 10_000 })
            return claudeVersionMeasure(stdout.trim().split('\n')[0] ?? '')
          },
        },
        {
          label: L('Tárhely'), source: 'stat, statfs',
          collect: () => {
            const fs = statfsSync(STORE_DIR)
            let store: { bytes: number } | { error: string }
            try { store = { bytes: dirSizeBytes(STORE_DIR, undefined, lang) } } catch (err) { store = { error: err instanceof Error ? err.message : String(err) } }
            return storageMeasure(getDbFileSizeMb(), store, Number(fs.bavail) * Number(fs.bsize), lang)
          },
        },
      ],
    },
  ]
}

const CACHE_MS = 60_000
// One cache per channel: a Discord /status must not get the Telegram block cached a minute ago, or the other way.
// And per language (LANGDECMD1221): the rows carry the language's text.
const cache = new Map<string, { at: number; value: SystemStatus }>()

export async function getSystemStatus(opts: { now?: number; specs?: BlockSpec[]; noCache?: boolean; channel?: StatusChannel; lang?: CommandLang } = {}): Promise<SystemStatus> {
  const now = opts.now ?? Date.now()
  const channel = opts.channel ?? 'telegram'
  const lang = opts.lang ?? commandLang()
  const key = `${channel}:${lang}`
  const hit = cache.get(key)
  if (!opts.noCache && !opts.specs && hit && now - hit.at < CACHE_MS) return hit.value
  const value = await runCollectors(opts.specs ?? liveBlockSpecs(now, channel, lang), now)
  if (!opts.specs) cache.set(key, { at: now, value })
  return value
}

export function _resetSystemStatusCacheForTest(): void {
  cache.clear()
}
