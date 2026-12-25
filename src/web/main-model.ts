// /model writes, owner slash commands (CMD920 3.3).
//
//   /model [set] <choice>            -> the choice's default hold (2 h), then back
//   /model [set] <choice> 4h|30m     -> custom hold
//   /model [set] <choice> keep       -> permanent: the app .env MAIN_AGENT_MODEL line
//   /model back                      -> back to the base model now
//   /model effort <level>            -> /effort on the session (cannot be measured)
//
// The default is a TEMPORARY switch: it never writes .env, so a respawn in
// between lands on the base model -- the safe direction. The hold lives in
// store/main-model-hold.json and is swept on the context-restart gate's main
// sweep: expiry -> quiet check -> /model <base> -> state removed -> owner
// notified on the main bot, over the Bot API without a main-session turn
// (a silent revert would confuse). Busy -> wait,
// and a block longer than 30 min is reported once. If the measured model is
// already the base (a respawn happened), the state is only removed.
//
// The choice list is explicit config (store/model-choices.json), not
// discovery: there is no closed model list in the code, and an unsupported
// model fails only when called. Without the file the only choice is the
// configured model, and the reply says so.

import { existsSync, readFileSync, unlinkSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { logger } from '../logger.js'
import { PROJECT_ROOT, STORE_DIR, MAIN_AGENT_ID } from '../config.js'
import { updateEnvFile } from '../env.js'
import { isValidModelId } from '../model-id.js'
import { contextLimitForModel } from '../context-guard.js'
import { atomicWriteFileSync } from './atomic-write.js'
import { readActiveModelFromProjectDir } from './active-model.js'
import { configDirFor } from './main-transcript-root.js'
import { readConfiguredMainModel } from './channel-monitor.js'
import { gatherGateInputs, sendSlashCommand, sendKey, mainSessionName } from './context-restart-gate-runner.js'
import { capturePane, mainAgentConfigDirIfSeparate } from './agent-process.js'
import { agentEffortLevel } from './agent-scaffold.js'
import { switchVerdict, humanBusy, SWITCH_TURN_QUIET_MS, type QuietVerdict } from './session-control.js'
import { notifyChannel } from '../notify.js'
import { registerCommand, parseCommand, resolveCommand } from './commands.js'
import { queuePendingWrite, readPendingWrite, runPendingWrite, clearPendingWrite, loggedCommand, tellDropped, PENDING_WRITE_FILE, PENDING_WRITE_TTL_MS, type PendingOrigin } from './pending-write.js'
import { formatDayClock, formatSpan, modelsDiffer, formatTokens } from './system-status.js'
import { EFFORT_LEVELS } from '../config-registry.js'
import { commandLang, type CommandLang, type Tri } from './command-lang.js'

// LANGDECMD1221: the owner-facing texts of /model writes, the hold sweep's notes and the turn-end retry.
// Model names, ids, effort levels and the 4h/30m/keep tokens stay as they are.
export const MODEL_TEXT = {
  choicesNotObject: {
    hu: 'model-choices.json: objektum kell (név -> { id, purpose, default_hold_minutes })',
    en: 'model-choices.json: must be an object (name -> { id, purpose, default_hold_minutes })',
    de: 'model-choices.json: muss ein Objekt sein (Name -> { id, purpose, default_hold_minutes })',
  },
  choiceBadId: {
    hu: (n: string) => `model-choices.json: "${n}" id-ja érvénytelen`,
    en: (n: string) => `model-choices.json: the id of "${n}" is invalid`,
    de: (n: string) => `model-choices.json: Die ID von „${n}“ ist ungültig`,
  },
  usage: {
    hu: 'Használat: /model [<választás>] [<effort>] [<idő>|keep], pl. /model opus, /model opus low 4m, /model low 5m, /model opus keep',
    en: 'Usage: /model [<choice>] [<effort>] [<time>|keep], e.g. /model opus, /model opus low 4m, /model low 5m, /model opus keep',
    de: 'Verwendung: /model [<Auswahl>] [<Effort>] [<Dauer>|keep], z. B. /model opus, /model opus low 4m, /model low 5m, /model opus keep',
  },
  twiceEffort: {
    hu: (r: string) => `Kétszer adtál meg effortot: „${r}”.`,
    en: (r: string) => `You gave an effort twice: “${r}”.`,
    de: (r: string) => `Du hast zweimal einen Effort angegeben: „${r}“.`,
  },
  twiceModel: {
    hu: (r: string) => `Kétszer adtál meg modellt: „${r}”.`,
    en: (r: string) => `You gave a model twice: “${r}”.`,
    de: (r: string) => `Du hast zweimal ein Modell angegeben: „${r}“.`,
  },
  twiceTime: {
    hu: (r: string) => `Kétszer adtál meg időt: „${r}”.`,
    en: (r: string) => `You gave a time twice: “${r}”.`,
    de: (r: string) => `Du hast zweimal eine Dauer angegeben: „${r}“.`,
  },
  notUnderstood: {
    hu: (r: string, names: string, fromFile: boolean, levels: string) => `Nem értem: „${r}”. Modell: ${names}${fromFile ? '' : ' (a store/model-choices.json hiányzik, csak a konfigurált modell)'} · effort: ${levels} · idő: 4h, 30m, keep.`,
    en: (r: string, names: string, fromFile: boolean, levels: string) => `I don't understand “${r}”. Model: ${names}${fromFile ? '' : ' (store/model-choices.json is missing, so only the configured model)'} · effort: ${levels} · time: 4h, 30m, keep.`,
    de: (r: string, names: string, fromFile: boolean, levels: string) => `„${r}“ verstehe ich nicht. Möglich sind: Modell ${names}${fromFile ? '' : ' (store/model-choices.json fehlt, daher nur das eingestellte Modell)'} · Effort ${levels} · Dauer 4h, 30m, keep.`,
  },
  noTarget: {
    hu: 'Nem váltottam: adj meg modellt vagy effortot, pl. /model opus 30m vagy /model low 5m.',
    en: 'Nothing switched: give a model or an effort, e.g. /model opus 30m or /model low 5m.',
    de: 'Nichts umgestellt: Gib ein Modell oder einen Effort an, z. B. /model opus 30m oder /model low 5m.',
  },
  holdBadModel: {
    hu: 'érvénytelen modell-azonosító a tartás-fájlban (model vagy revert_to)',
    en: 'invalid model id in the hold file (model or revert_to)',
    de: 'ungültige Modell-ID in der Befristungsdatei (model oder revert_to)',
  },
  holdBadEffort: {
    hu: 'érvénytelen effort-érték a tartás-fájlban (effort vagy revert_effort)',
    en: 'invalid effort value in the hold file (effort or revert_effort)',
    de: 'ungültiger Effort-Wert in der Befristungsdatei (effort oder revert_effort)',
  },
  holdBadField: {
    hu: 'hiányzó vagy hibás mező (model+revert_to vagy effort, és until)',
    en: 'missing or invalid field (model+revert_to or effort, and until)',
    de: 'fehlendes oder ungültiges Feld (model+revert_to oder effort, und until)',
  },
  windowWarning: {
    hu: (m: string, l: string, a: string) => `Figyelem: a(z) ${m} kontextus-ablaka (${l}) kisebb, mint a beállított tömörítési határ (${a}); a Claude Code ilyenkor szó nélkül levágja a kontextust.`,
    en: (m: string, l: string, a: string) => `Warning: the context window of ${m} (${l}) is smaller than the configured compaction limit (${a}); Claude Code then cuts the context without a word.`,
    de: (m: string, l: string, a: string) => `Achtung: Das Kontextfenster von ${m} (${l}) ist kleiner als die eingestellte Komprimierungsgrenze (${a}). Claude Code schneidet den Kontext dann kommentarlos ab.`,
  },
  confirmStuck: {
    hu: (n: string, session: string) => `Figyelem: a Claude Code megerősítést kért a váltáshoz (${n}, „Switch model?”), és az ablak a válaszom után is nyitva maradt. Amíg nyitva van, a fő session nem fogad üzenetet. Kézi feloldás a gépen: tmux send-keys -t ${session} 1`,
    en: (n: string, session: string) => `Warning: Claude Code asked to confirm the switch (${n}, “Switch model?”), and the dialog stayed open after my reply. While it is open, the main session takes no messages. To clear it by hand on the machine: tmux send-keys -t ${session} 1`,
    de: (n: string, session: string) => `Achtung: Claude Code hat für den Wechsel (${n}, „Switch model?“) eine Bestätigung verlangt, und der Dialog ist nach meiner Antwort offen geblieben. Solange er offen ist, nimmt die Hauptsitzung keine Nachrichten an. Schließen kannst du ihn am Rechner von Hand mit: tmux send-keys -t ${session} 1`,
  },
  effortAuto: { hu: 'alap (auto)', en: 'default (auto)', de: 'Standard (auto)' },
  rejected: {
    hu: (m: string, why: string) => `Nem váltottam: a Claude Code elutasította a(z) ${m} modellt${why ? ` (${why})` : ''}.`,
    en: (m: string, why: string) => `Nothing switched: Claude Code rejected the model ${m}${why ? ` (${why})` : ''}.`,
    de: (m: string, why: string) => `Nicht umgestellt: Claude Code hat das Modell ${m} abgelehnt${why ? ` (${why})` : ''}.`,
  },
  choicesUnreadable: {
    hu: (e: string) => `Nem váltottam: a választék olvashatatlan (${e}).`,
    en: (e: string) => `Nothing switched: the choice list cannot be read (${e}).`,
    de: (e: string) => `Nicht umgestellt: Die Modellauswahl ist nicht lesbar (${e}).`,
  },
  badChoiceId: {
    hu: (id: string) => `Nem váltottam: érvénytelen modell-azonosító: ${id}`,
    en: (id: string) => `Nothing switched: invalid model id: ${id}`,
    de: (id: string) => `Nicht umgestellt: ungültige Modell-ID: ${id}`,
  },
  noEffortSupport: {
    hu: (n: string) => `Nem állítottam: a most futó ${n} nem támogat effortot.`,
    en: (n: string) => `Not set: the running model ${n} does not support effort.`,
    de: (n: string) => `Nicht eingestellt: Das laufende Modell ${n} unterstützt keinen Effort.`,
  },
  busySwitch: {
    hu: (why: string) => `Nem váltottam: a session ${why}.`,
    en: (why: string) => `Nothing switched: the session ${why}.`,
    de: (why: string) => `Nicht umgestellt: Die Sitzung ${why}.`,
  },
  busySet: {
    hu: (why: string) => `Nem állítottam: a session ${why}.`,
    en: (why: string) => `Not set: the session ${why}.`,
    de: (why: string) => `Nicht eingestellt: Die Sitzung ${why}.`,
  },
  switched: { hu: (n: string) => `Átváltva: ${n}.`, en: (n: string) => `Switched: ${n}.`, de: (n: string) => `Umgestellt: ${n}.` },
  sentUnacked: {
    hu: (n: string) => `Elküldve: ${n} (a Claude Code még nem igazolta vissza).`,
    en: (n: string) => `Sent: ${n} (Claude Code has not confirmed it yet).`,
    de: (n: string) => `Gesendet: ${n} (Claude Code hat es noch nicht bestätigt).`,
  },
  effortDropped: {
    hu: (n: string, l: string) => `A ${n} nem támogat effortot, a(z) ${l} szintet nem küldtem el.`,
    en: (n: string, l: string) => `${n} does not support effort, so I did not send the level ${l}.`,
    de: (n: string, l: string) => `${n} unterstützt keinen Effort, die Stufe ${l} habe ich deshalb nicht gesendet.`,
  },
  effortSet: { hu: (l: string) => `Effort: ${l}.`, en: (l: string) => `Effort: ${l}.`, de: (l: string) => `Effort: ${l}.` },
  keepModel: {
    hu: (n: string) => `Tartós: újraindulás után is ${n} indul.`,
    en: (n: string) => `Permanent: ${n} starts after a restart too.`,
    de: (n: string) => `Dauerhaft: ${n} bleibt auch nach einem Neustart.`,
  },
  keepEffortOnly: {
    hu: 'A „keep” csak a modellre vonatkozik; az effort a session következő újraindulásáig marad.',
    en: '“keep” applies to the model only; the effort stays until the session restarts next time.',
    de: '„keep“ gilt nur für das Modell. Der Effort bleibt bis zum nächsten Neustart der Sitzung.',
  },
  temporary: {
    hu: (u: string, span: string, back: string) => `Ideiglenes: ${u}-ig (${span}), utána vissza: ${back}.`,
    en: (u: string, span: string, back: string) => `Temporary: until ${u} (${span}), then back to: ${back}.`,
    de: (u: string, span: string, back: string) => `Befristet bis ${u} (${span}), danach zurück auf ${back}.`,
  },
  willReport: {
    hu: 'Ha a következő kör mást mér, szólok.',
    en: 'If the next round shows a different model, I will tell you.',
    de: 'Zeigt die nächste Runde ein anderes Modell, sage ich dir Bescheid.',
  },
  holdUnreadable: {
    hu: (e: string) => `Nem váltottam: a main-model-hold.json olvashatatlan (${e}).`,
    en: (e: string) => `Nothing switched: main-model-hold.json cannot be read (${e}).`,
    de: (e: string) => `Nicht umgestellt: main-model-hold.json ist nicht lesbar (${e}).`,
  },
  alreadyBase: {
    hu: (n: string) => `Már az alapmodell fut: ${n}.`,
    en: (n: string) => `The base model is already running: ${n}.`,
    de: (n: string) => `Das Standardmodell läuft schon: ${n}.`,
  },
  backWhenFree: {
    hu: (why: string) => `A session ${why}; a visszaváltás megtörténik, amint szabad.`,
    en: (why: string) => `The session ${why}; the switch back happens as soon as it is free.`,
    de: (why: string) => `Die Sitzung ${why}. Zurückgestellt wird, sobald sie frei ist.`,
  },
  badConfigId: {
    hu: (v: string) => `Nem váltottam: érvénytelen modell-azonosító a konfigurációban: ${v}`,
    en: (v: string) => `Nothing switched: invalid model id in the configuration: ${v}`,
    de: (v: string) => `Nicht umgestellt: ungültige Modell-ID in der Konfiguration: ${v}`,
  },
  backAcked: { hu: (n: string) => `Visszaváltva: ${n}`, en: (n: string) => `Switched back: ${n}`, de: (n: string) => `Zurückgestellt: ${n}` },
  backSent: {
    hu: (n: string) => `Elküldve: vissza ${n}-ra (a Claude Code még nem igazolta vissza)`,
    en: (n: string) => `Sent: back to ${n} (Claude Code has not confirmed it yet)`,
    de: (n: string) => `Gesendet: zurück auf ${n} (Claude Code hat es noch nicht bestätigt)`,
  },
  holdCleared: { hu: ', a tartás törölve', en: ', the hold is removed', de: ', die Befristung ist aufgehoben' },
  effortBack: { hu: (l: string) => `Effort vissza: ${l}.`, en: (l: string) => `Effort back to: ${l}.`, de: (l: string) => `Effort zurück auf: ${l}.` },
  effortUsage: {
    hu: (levels: string) => `Használat: /model effort <${levels}>`,
    en: (levels: string) => `Usage: /model effort <${levels}>`,
    de: (levels: string) => `Verwendung: /model effort <${levels}>`,
  },
  mismatch: {
    hu: (m: string, want: string, back: string) => `Figyelem: a váltás után ${m} fut, nem ${want}. A tartás marad, lejáratkor visszaváltok: ${back}.`,
    en: (m: string, want: string, back: string) => `Warning: after the switch ${m} is running, not ${want}. The hold stays; when it expires I switch back to: ${back}.`,
    de: (m: string, want: string, back: string) => `Achtung: Nach dem Wechsel läuft ${m}, nicht ${want}. Die Befristung bleibt. Wenn sie abläuft, stelle ich auf ${back} zurück.`,
  },
  blockAlert: {
    hu: (at: string, mins: number, why: string, back: string) => `A modell-tartás ${at}-kor lejárt, de a session ${mins} perce foglalt (${why}); a visszaváltás (${back}) vár. Mi fut: /runs`,
    en: (at: string, mins: number, why: string, back: string) => `The model hold expired at ${at}, but the session has been busy for ${mins} min (it ${why}); the switch back (${back}) is waiting. What is running: /runs`,
    de: (at: string, mins: number, why: string, back: string) => `Die Modell-Befristung ist am ${at} abgelaufen, aber die Sitzung ist seit ${mins} Min. beschäftigt (sie ${why}). Das Zurückstellen auf ${back} wartet. Was läuft: /runs`,
  },
  stuckExpired: {
    hu: (t: string) => `A tartás lejárt, a visszaváltás elakadt. ${t}`,
    en: (t: string) => `The hold expired, and the switch back got stuck. ${t}`,
    de: (t: string) => `Die Befristung ist abgelaufen, das Zurückstellen hängt. ${t}`,
  },
  sweepBackAcked: {
    hu: (a: string, b: string) => `visszaváltva ${a} -> ${b}`,
    en: (a: string, b: string) => `switched back ${a} -> ${b}`,
    de: (a: string, b: string) => `zurückgestellt ${a} -> ${b}`,
  },
  sweepBackSent: {
    hu: (b: string) => `vissza ${b}-ra elküldve (a Claude Code még nem igazolta vissza)`,
    en: (b: string) => `sent back to ${b} (Claude Code has not confirmed it yet)`,
    de: (b: string) => `zurück auf ${b} gesendet (Claude Code hat es noch nicht bestätigt)`,
  },
  sweepEffortBack: { hu: (l: string) => `effort vissza: ${l}`, en: (l: string) => `effort back to: ${l}`, de: (l: string) => `Effort zurück auf: ${l}` },
  holdExpired: { hu: (p: string) => `A tartás lejárt: ${p}.`, en: (p: string) => `The hold expired: ${p}.`, de: (p: string) => `Die Befristung ist abgelaufen: ${p}.` },
  superseded: {
    hu: (t: string) => `(A sorban várakozó „${t}” törölve: ez a parancs felülírta.)`,
    en: (t: string) => `(The queued “${t}” was dropped: this command overrides it.)`,
    de: (t: string) => `(Das wartende „${t}“ wurde verworfen: Dieser Befehl hat es ersetzt.)`,
  },
  retryLater: {
    hu: (m: number) => `A kör végén megpróbálom, és szólok az eredményről (legfeljebb ${m} percig).`,
    en: (m: number) => `I will try at the end of the round and tell you how it went (for up to ${m} minutes).`,
    de: (m: number) => `Ich versuche es am Ende der Runde (höchstens ${m} Minuten lang) und sage dir dann, wie es ausgegangen ist.`,
  },
  usageSet: {
    hu: (levels: string) => `/model [<választás>] [<${levels}>] [<idő>|keep]`,
    en: (levels: string) => `/model [<choice>] [<${levels}>] [<time>|keep]`,
    de: (levels: string) => `/model [<Auswahl>] [<${levels}>] [<Dauer>|keep]`,
  },
  descSet: {
    hu: 'modell és/vagy effort; alapból 2 óra, majd vissza; keep = tartós (.env)',
    en: 'model and/or effort; 2 hours by default, then back; keep = permanent (.env)',
    de: 'Modell und/oder Effort; standardmäßig 2 Stunden, dann zurück; keep = dauerhaft (.env)',
  },
  descDefault: {
    hu: 'azonnal vissza az alapmodellre (és az alap effortra)',
    en: 'back to the base model right away (and to the base effort)',
    de: 'sofort zurück zum Standardmodell (und zum Standard-Effort)',
  },
} satisfies Record<string, Tri<unknown>>

export const DEFAULT_HOLD_MINUTES = 120
export const BLOCK_ALERT_MS = 30 * 60_000
export { EFFORT_LEVELS }
// Claude Code decides effort support per model (2.1.110, measured in the
// binary: a capability table first, then every `haiku` id -> no effort). A
// `/effort` sent while haiku runs is stored and ignored, so the reply must not
// claim it (owner feedback 2026-09-24: "Effort: high" after /model haiku high).
export function modelSupportsEffort(id: string): boolean {
  return !/haiku/i.test(id)
}

// The CLI's own default: what an effort hold goes back to when no effort is configured.
export const EFFORT_AUTO = 'auto'

export const MODEL_CHOICES_FILE = join(STORE_DIR, 'model-choices.json')
export const MODEL_HOLD_FILE = join(STORE_DIR, 'main-model-hold.json')
/** The last /model this module sent to the session: { model, at } (epoch ms). */
export const MODEL_LAST_SENT_FILE = join(STORE_DIR, 'main-model-last-sent.json')

/** acked: the CLI printed its "Set model to" line for this send. */
export interface LastSent { model: string; at: number; acked: boolean }

export function readLastSent(file: string): LastSent | null {
  try {
    const p = JSON.parse(readFileSync(file, 'utf-8')) as Partial<LastSent>
    return typeof p.model === 'string' && typeof p.at === 'number' && Number.isFinite(p.at)
      ? { model: p.model, at: p.at, acked: p.acked === true }
      : null
  } catch { return null }
}

function writeLastSent(file: string, model: string, at: number, acked: boolean): void {
  try {
    mkdirSync(dirname(file), { recursive: true })
    atomicWriteFileSync(file, JSON.stringify({ model, at, acked }) + '\n')
  } catch (err) {
    logger.warn({ err, file }, 'main-model: last-sent marker not written')
  }
}

// Claude Code answers a /model with a "Set model to ..." line in the pane
// (measured: "Set model to claude-opus-5[1m]" and, on another build,
// "Set model to `Opus 5 (1M context)`" -- so only the prefix is matched, never
// the name). One count before the send, one after: an increase is the CLI's
// own acknowledgement. Visible pane only; if an old line scrolls off at the
// same moment the count does not rise and the reply stays the cautious
// "elküldve" -- never a false "átváltva".
export function countModelAcks(pane: string | null): number | null {
  return pane === null ? null : (pane.match(/Set model to\b/g) ?? []).length
}

// The CLI refuses a model it does not support with an API error in the pane,
// e.g. "API error: 400 {...Claude Code 2.1.110 does not support this model;
// version 2.1.251 or newer is required...}" (measured on the test bot,
// 2026-09-23, /model fable). Counted like the acks: a rise after our send is
// a refusal; its message, when readable, goes into the reply.
// The last "Set model to ..." line on the pane (ANSI-free, whitespace-folded).
// A change of it after our send is an ack even when the count did not rise
// because an older ack scrolled off (measured on the test bot, 2026-09-23:
// "/model default" switched, the reply said "a visszaigazolást nem láttam").
export function lastModelAck(pane: string | null): string | null {
  if (!pane) return null
  const all = [...pane.matchAll(/Set model to[^\n]*/g)]
  return all.length ? all[all.length - 1][0].replace(/\s+/g, ' ').trim() : null
}

export function countModelRejections(pane: string | null): number | null {
  return pane === null ? null : (pane.match(/API error: \d{3}/g) ?? []).length
}

export function lastRejectionMessage(pane: string | null): string | null {
  if (!pane) return null
  const flat = pane.replace(/\s*\n\s*/g, ' ')
  const all = [...flat.matchAll(/"message":"((?:[^"\\]|\\.)*)"/g)]
  return all.length ? all[all.length - 1][1] : null
}

export interface ModelChoice {
  name: string
  id: string
  purpose?: string
  defaultHoldMinutes: number
}

export interface ChoiceList {
  choices: ModelChoice[]
  /** false: store/model-choices.json is missing, the list is the configured model only. */
  fromFile: boolean
}

// Throws on a corrupt file: a broken choice list must not silently shrink
// to "the configured model".
export function readModelChoices(file: string, configured: string): ChoiceList {
  if (!existsSync(file)) {
    return { choices: [{ name: configured, id: configured, defaultHoldMinutes: DEFAULT_HOLD_MINUTES }], fromFile: false }
  }
  const parsed = JSON.parse(readFileSync(file, 'utf-8')) as Record<string, { id?: unknown; purpose?: unknown; default_hold_minutes?: unknown }>
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(MODEL_TEXT.choicesNotObject[commandLang()])
  const choices: ModelChoice[] = []
  for (const [name, v] of Object.entries(parsed)) {
    if (!v || typeof v.id !== 'string' || !isValidModelId(v.id)) throw new Error(MODEL_TEXT.choiceBadId[commandLang()](name))
    const hold = typeof v.default_hold_minutes === 'number' && v.default_hold_minutes > 0 ? Math.floor(v.default_hold_minutes) : DEFAULT_HOLD_MINUTES
    choices.push({ name, id: v.id, purpose: typeof v.purpose === 'string' ? v.purpose : undefined, defaultHoldMinutes: hold })
  }
  return { choices, fromFile: true }
}

export function resolveChoice(arg: string, list: ChoiceList): ModelChoice | null {
  const a = arg.trim().toLowerCase()
  return list.choices.find(c => c.name.toLowerCase() === a) ?? list.choices.find(c => c.id.toLowerCase() === a) ?? null
}

export interface ModelArgs {
  choice: ModelChoice | null
  effort: string | null
  hold: number | 'keep' | undefined
}

// One line, order-free: /model [<choice>] [<effort>] [<time>|keep]. The three
// parts cannot be confused -- a choice comes from the list, an effort from the
// fixed level set, a time is 4h / 30m / 90 / keep -- so `/model opus low 4m`,
// `/model low 5m` (effort only, on a timer) and `/model opus` all parse. The
// separate `/model effort <level>` form is gone: nothing shipped yet
// (ELSOKOR922 Phase 7, owner decision 2026-09-22).
export function parseModelArgs(args: string[], list: ChoiceList, lang: CommandLang = commandLang()): ModelArgs | string {
  const T = MODEL_TEXT
  const a = args[0]?.toLowerCase() === 'set' ? args.slice(1) : args
  if (a.length === 0) return T.usage[lang]
  const out: ModelArgs = { choice: null, effort: null, hold: undefined }
  for (const raw of a) {
    const t = raw.trim().toLowerCase()
    // "/model effort high" (the plan's form) = "/model high"
    if (t === 'effort') continue
    if ((EFFORT_LEVELS as readonly string[]).includes(t)) {
      if (out.effort) return T.twiceEffort[lang](raw)
      out.effort = t
      continue
    }
    const choice = resolveChoice(t, list)
    if (choice) {
      if (out.choice) return T.twiceModel[lang](raw)
      out.choice = choice
      continue
    }
    const hold = parseHold(t)
    if (hold !== null && hold !== undefined) {
      if (out.hold !== undefined) return T.twiceTime[lang](raw)
      out.hold = hold
      continue
    }
    const names = list.choices.map(c => c.name).join(', ')
    return T.notUnderstood[lang](raw, names, list.fromFile, EFFORT_LEVELS.join('|'))
  }
  if (!out.choice && !out.effort) return T.noTarget[lang]
  return out
}

/** '4h' | '30m' | '90' (minutes) -> minutes; 'keep' -> 'keep'; else null. */
export function parseHold(arg: string | undefined): number | 'keep' | null | undefined {
  if (arg === undefined) return undefined
  const a = arg.trim().toLowerCase()
  if (a === 'keep') return 'keep'
  const m = a.match(/^(\d{1,4})(h|m)?$/)
  if (!m) return null
  const n = Number(m[1])
  if (n <= 0) return null
  const minutes = m[2] === 'h' ? n * 60 : n
  return minutes > 7 * 24 * 60 ? null : minutes
}

export interface HoldState {
  /** null: an effort-only hold (the model was not switched). */
  model: string | null
  name: string
  revert_to: string | null
  /** The effort held, and what to put back -- null when it was not part of it. */
  effort: string | null
  /** null with a non-null `effort`: no configured base, so it cannot be put back. */
  revert_effort: string | null
  /** epoch ms */
  until: number
  set_at: number
  verify_pending: boolean
  blocked_since: number | null
  block_alert_at: number | null
}

export type HoldRead = { state: HoldState | null; error?: string }

export function readHold(file: string, lang: CommandLang = commandLang()): HoldRead {
  if (!existsSync(file)) return { state: null }
  try {
    const p = JSON.parse(readFileSync(file, 'utf-8')) as Partial<HoldState>
    const hasModel = typeof p.model === 'string' && typeof p.revert_to === 'string'
    // Validated on read, like the choice path (#1530 review, point 4): the
    // file is not the owner's words, and `revert_to` ends up typed into the
    // session pane (`send-keys -l`, newlines included) on expiry and on
    // /model back.
    if (hasModel && (!isValidModelId(p.model) || !isValidModelId(p.revert_to))) {
      return { state: null, error: MODEL_TEXT.holdBadModel[lang] }
    }
    // The effort values are typed into the pane the same way (`/effort <v>`).
    const effortOk = (v: unknown) => v === undefined || v === null || v === EFFORT_AUTO || (EFFORT_LEVELS as readonly string[]).includes(v as string)
    if (!effortOk(p.effort) || !effortOk(p.revert_effort)) {
      return { state: null, error: MODEL_TEXT.holdBadEffort[lang] }
    }
    const hasEffort = typeof p.effort === 'string'
    if ((!hasModel && !hasEffort) || typeof p.until !== 'number' || !Number.isFinite(p.until)) {
      return { state: null, error: MODEL_TEXT.holdBadField[lang] }
    }
    return {
      state: {
        model: hasModel ? (p.model as string) : null,
        name: typeof p.name === 'string' ? p.name : (p.model ?? p.effort ?? ''),
        revert_to: hasModel ? (p.revert_to as string) : null,
        effort: hasEffort ? (p.effort as string) : null,
        revert_effort: typeof p.revert_effort === 'string' ? p.revert_effort : null,
        until: p.until,
        set_at: typeof p.set_at === 'number' ? p.set_at : 0,
        verify_pending: p.verify_pending === true,
        blocked_since: typeof p.blocked_since === 'number' ? p.blocked_since : null,
        block_alert_at: typeof p.block_alert_at === 'number' ? p.block_alert_at : null,
      },
    }
  } catch (err) {
    return { state: null, error: err instanceof Error ? err.message : String(err) }
  }
}

export function writeHold(file: string, state: HoldState): void {
  mkdirSync(dirname(file), { recursive: true })
  atomicWriteFileSync(file, JSON.stringify(state, null, 2) + '\n')
}

export function clearHold(file: string): void {
  try { unlinkSync(file) } catch { /* already gone */ }
}

// autoCompactWindow: a smaller-window model is silently cut by the CLI.
export function readAutoCompactWindow(): number | null {
  const env = Number(process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW)
  if (Number.isFinite(env) && env > 0) return env
  try {
    const s = JSON.parse(readFileSync(join(PROJECT_ROOT, '.claude', 'settings.json'), 'utf-8'))
    const v = Number(s?.autoCompactWindow)
    return Number.isFinite(v) && v > 0 ? v : null
  } catch { return null }
}

export function windowWarning(modelId: string, autoCompactWindow: number | null, lang: CommandLang = commandLang()): string | null {
  if (autoCompactWindow === null) return null
  const limit = contextLimitForModel(modelId)
  return limit < autoCompactWindow
    ? MODEL_TEXT.windowWarning[lang](modelId, formatTokens(limit), formatTokens(autoCompactWindow))
    : null
}

// ---- side effects, injectable for tests --------------------------------------

export interface ModelDeps {
  now: () => number
  choicesFile: string
  holdFile: string
  configured: () => string
  /** The measured model, optionally only from transcript lines at/after sinceSec. */
  measured: (sinceSec?: number) => string | null
  quiet: (nowMs: number) => QuietVerdict
  send: (command: string) => Promise<void>
  writeEnv: (updates: Record<string, string>) => void
  notify: (text: string) => Promise<boolean>
  autoCompactWindow: () => number | null
  lastSentFile: string
  /** The effort level configured for the session, if any (the revert target). */
  configuredEffort: () => string | null
  /** Count of "Set model to" lines in the visible pane; null = not capturable. */
  ackCount: () => number | null
  /** The visible pane, for the CLI's refusal of a model (API error). */
  pane: () => string | null
  /** Pause between two ack reads (the ack wait is bounded, see sendModel). */
  sleep: (ms: number) => Promise<void>
  /** One named key into the main pane (answers the CLI's "Switch model?"). */
  key: (key: string) => Promise<void>
  /** Arm (untilMs) or disarm (null) the one-shot hold-expiry timer. */
  scheduleExpiry: (untilMs: number | null) => void
}

// Measured on the test pane: the CLI prints "Set model to ..." ~1.0-1.1 s after
// the send (a fixed 0.7 s read missed it). The read stops at the first
// increase; the bound only caps a slow or silent CLI.
const ACK_WAIT_MS = 3000
const ACK_STEP_MS = 250

// One timer, armed at the exact hold expiry. The 5-minute sweep (the gate's
// disabled-recheck cadence) stays as the fallback -- after a dashboard restart,
// or when the session is busy at expiry -- but it no longer decides WHEN a
// hold ends (ELSOKOR922 Phase 7 A-smoke: a 3-minute hold reverted 5 minutes
// late, and its confirmation arrived with the same delay).
let expiryTimer: ReturnType<typeof setTimeout> | null = null

export function scheduleHoldExpiry(untilMs: number | null, nowMs = Date.now()): void {
  if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null }
  if (untilMs === null) return
  const delay = Math.max(0, untilMs - nowMs) + 1000
  expiryTimer = setTimeout(() => {
    expiryTimer = null
    sweepModelHold(Date.now()).catch(err => logger.warn({ err }, 'main-model: expiry sweep failed'))
  }, delay)
  expiryTimer.unref?.()
}

/** At boot: re-arm the expiry timer from a hold that survived the restart. */
export function armHoldExpiryFromFile(file: string = MODEL_HOLD_FILE): void {
  const { state } = readHold(file)
  if (state) scheduleHoldExpiry(state.until)
}

export const liveModelDeps: ModelDeps = {
  now: Date.now,
  choicesFile: MODEL_CHOICES_FILE,
  holdFile: MODEL_HOLD_FILE,
  configured: () => readConfiguredMainModel(PROJECT_ROOT),
  measured: (sinceSec) => readActiveModelFromProjectDir(PROJECT_ROOT, sinceSec, configDirFor(MAIN_AGENT_ID)),
  quiet: (nowMs) => {
    const { cfg, inputs } = gatherGateInputs(MAIN_AGENT_ID, nowMs)
    return switchVerdict(inputs, cfg)
  },
  send: (command) => sendSlashCommand(mainSessionName(), command),
  key: (k) => sendKey(mainSessionName(), k),
  writeEnv: updateEnvFile,
  // ELSOKOR922 D-4: the runner's own messages go out on the main bot, over
  // the Bot API, without a main-session turn (no second bot any more).
  // notifyChannel resolves the delivery outcome (false = skipped or lost), so
  // the dependency's boolean is the real one, not an unconditional true.
  notify: (text) => notifyChannel(text),
  autoCompactWindow: readAutoCompactWindow,
  lastSentFile: MODEL_LAST_SENT_FILE,
  configuredEffort: () => readConfiguredEffort()?.value ?? null,
  ackCount: () => countModelAcks(capturePane(mainSessionName())),
  pane: () => capturePane(mainSessionName()),
  sleep: (ms) => new Promise(r => setTimeout(r, ms)),
  scheduleExpiry: (untilMs) => scheduleHoldExpiry(untilMs),
}

// MODELCONFIRM1005: on a cached conversation the CLI does not switch at once,
// it asks first. Measured 2026-10-05 on the live main session, after a
// "/model set sonnet55 keep" from the owner:
//     Switch model?
//     Your next response will be slower and use more tokens
//     This conversation is cached for the current model. Switching to Sonnet 5.5
//     means the full history gets re-read on your next message.
//     ❯ 1. Yes, switch to Sonnet 5.5
//       2. No, go back
// Nothing answered it, so the whole session sat in the dialog for half an hour:
// every inbound message queued behind it and the owner's "Itt vagy?" went
// unanswered. The owner asked for the switch, so the answer is 1 -- typed only
// while this exact dialog is the open one (its title AND its "1. Yes, switch
// to" option in the visible tail of the pane, not anywhere in the scrollback).
export function modelSwitchConfirmOpen(pane: string | null): boolean {
  if (!pane) return false
  const tail = pane.split('\n').map((l) => l.trim()).filter((l) => l !== '').slice(-12)
  return tail.some((l) => l === 'Switch model?') && tail.some((l) => /^(?:❯\s*)?1\.\s*Yes, switch to\b/.test(l))
}

// Send a /model and wait (bounded) for the CLI's acknowledgement. Records the
// send so a status can say "switched since the last measured turn".
export interface SendOutcome {
  acked: boolean
  /** The CLI refused the model (API error in the pane): the message, or '' if unreadable. */
  rejected: string | null
  /** The "Switch model?" confirmation was open and still is after our answer: the session is wedged. */
  confirmStuck: boolean
}

async function sendModel(modelId: string, deps: ModelDeps): Promise<SendOutcome> {
  const before = deps.ackCount()
  const paneBefore = deps.pane()
  const rejBefore = countModelRejections(paneBefore)
  const lastAckBefore = lastModelAck(paneBefore)
  await deps.send(`/model ${modelId}`)
  const sentAt = deps.now()
  let acked = false
  let rejected: string | null = null
  let answered = false
  let confirmStuck = false
  if (before !== null) {
    let budget = ACK_WAIT_MS
    for (let waited = 0; waited < budget && !acked && rejected === null; waited += ACK_STEP_MS) {
      await deps.sleep(ACK_STEP_MS)
      if (!answered && modelSwitchConfirmOpen(deps.pane())) {
        await deps.key('1')
        answered = true
        budget = waited + ACK_WAIT_MS // a fresh ack window after the answer
        continue
      }
      const after = deps.ackCount()
      const pane = deps.pane()
      const lastAck = lastModelAck(pane)
      acked = (after !== null && after > before) || (lastAck !== null && lastAck !== lastAckBefore)
      if (!acked && rejBefore !== null) {
        const rej = countModelRejections(pane)
        if (rej !== null && rej > rejBefore) rejected = lastRejectionMessage(pane) ?? ''
      }
    }
    if (!acked && rejected === null) confirmStuck = modelSwitchConfirmOpen(deps.pane())
  }
  writeLastSent(deps.lastSentFile, modelId, sentAt, acked)
  return { acked, rejected, confirmStuck }
}

// The owner-facing text when the confirmation stayed open: the session takes no
// message until someone answers it, so the reply says how.
function confirmStuckText(modelId: string, deps: ModelDeps, lang: CommandLang): string {
  return MODEL_TEXT.confirmStuck[lang](shortName(modelId, deps), mainSessionName())
}

// Short name for an id (opus, sonnet) from the choice list; the id when unknown.
function shortName(id: string | null, deps: ModelDeps): string {
  if (!id) return '?'
  try {
    const c = readModelChoices(deps.choicesFile, deps.configured()).choices.find(x => !modelsDiffer(x.id, id))
    return c ? c.name : id
  } catch { return id }
}

// "16:20" when it is today, "09. 25. 16:20" otherwise (same as the /model view).
function clockShort(ms: number, now: number, lang: CommandLang): string {
  const a = formatDayClock(ms, undefined, lang), b = formatDayClock(now, undefined, lang)
  return a.slice(0, -5) === b.slice(0, -5) ? a.slice(-5) : a
}

function effortName(level: string, lang: CommandLang): string {
  return level === EFFORT_AUTO ? MODEL_TEXT.effortAuto[lang] : level
}

function rejectedText(modelId: string, why: string, lang: CommandLang): string {
  return MODEL_TEXT.rejected[lang](modelId, why)
}

// A hold that expired while the session was busy: the Stop hook reports the
// end of every main-session turn (marveen-commands.py --stop -> POST
// /api/commands/turn-ended). The revert then gets ONE retry, once the turn has
// been quiet for the switch window -- an event, not a poll; the 5-minute sweep
// stays the fallback.
export function onMainTurnEnded(nowMs: number, holdFile: string = MODEL_HOLD_FILE): boolean {
  let armed = false
  // A write the session was busy for waits for exactly this moment.
  if (readPendingWrite()) {
    logger.info({ inMs: SWITCH_TURN_QUIET_MS + 1000 }, 'main-model: turn ended, pending write armed')
    setTimeout(() => {
      runPendingWrite(Date.now()).catch(err => logger.warn({ err }, 'main-model: pending write failed'))
    }, SWITCH_TURN_QUIET_MS + 1000).unref?.()
    armed = true
  }
  const { state } = readHold(holdFile)
  if (state && nowMs >= state.until) {
    scheduleHoldExpiry(nowMs + SWITCH_TURN_QUIET_MS, nowMs)
    armed = true
  }
  return armed
}

// ---- /model [set] -------------------------------------------------------------

export interface StepResult {
  ok: boolean
  text: string
  /** Refused only because the session was busy: worth retrying at turn end. */
  busy?: boolean
}

const fail = (text: string): StepResult => ({ ok: false, text })
const failBusy = (text: string): StepResult => ({ ok: false, text, busy: true })
const ok = (text: string): StepResult => ({ ok: true, text })

export async function setModel(args: string[], deps: ModelDeps = liveModelDeps, lang: CommandLang = commandLang()): Promise<StepResult> {
  const T = MODEL_TEXT
  const configured = deps.configured()
  let list: ChoiceList
  try {
    list = readModelChoices(deps.choicesFile, configured)
  } catch (err) {
    return fail(T.choicesUnreadable[lang](err instanceof Error ? err.message : String(err)))
  }
  const parsed = parseModelArgs(args, list, lang)
  if (typeof parsed === 'string') return fail(parsed)
  const { choice, hold } = parsed
  let effort = parsed.effort
  if (choice && !isValidModelId(choice.id)) return fail(T.badChoiceId[lang](choice.id))
  let effortDropped: string | null = null
  if (effort) {
    const target = choice?.id ?? readHold(deps.holdFile, lang).state?.model ?? configured
    if (!modelSupportsEffort(target)) {
      if (!choice) return fail(T.noEffortSupport[lang](shortName(target, deps)))
      effortDropped = effort
      effort = null
    }
  }
  const now = deps.now()
  const verdict = deps.quiet(now)
  if (!verdict.quiet) return failBusy(T.busySwitch[lang](humanBusy(verdict.reason, lang)))

  const lines: string[] = []
  let acked = false
  if (choice) {
    const out = await sendModel(choice.id, deps)
    if (out.rejected !== null) return fail(rejectedText(choice.id, out.rejected, lang))
    // No /effort into an open dialog, no hold: the owner first has to unblock it.
    if (out.confirmStuck) return fail(confirmStuckText(choice.id, deps, lang))
    acked = out.acked
    lines.push(acked ? T.switched[lang](choice.name) : T.sentUnacked[lang](choice.name))
    if (effortDropped) lines.push(T.effortDropped[lang](choice.name, effortDropped))
  }
  if (effort) {
    await deps.send(`/effort ${effort}`)
    writeEffortSent(effortSentFileFor(deps.lastSentFile), effort, now)
    lines.push(T.effortSet[lang](effort))
  }

  const baseEffort = deps.configuredEffort()
  if (hold === 'keep') {
    if (choice) deps.writeEnv({ MAIN_AGENT_MODEL: choice.id })
    clearHold(deps.holdFile)
    deps.scheduleExpiry(null)
    lines.push(choice
      ? T.keepModel[lang](choice.name)
      : T.keepEffortOnly[lang])
  } else {
    const minutes = hold ?? choice?.defaultHoldMinutes ?? DEFAULT_HOLD_MINUTES
    const until = now + minutes * 60_000
    writeHold(deps.holdFile, {
      model: choice?.id ?? null, name: choice?.name ?? (effort as string), revert_to: choice ? configured : null,
      effort: effort ?? null, revert_effort: effort ? (baseEffort ?? EFFORT_AUTO) : null,
      until, set_at: now, verify_pending: choice !== null, blocked_since: null, block_alert_at: null,
    })
    deps.scheduleExpiry(until)
    const back = [choice ? shortName(configured, deps) : null, effort ? `effort ${effortName(baseEffort ?? EFFORT_AUTO, lang)}` : null]
      .filter(Boolean).join(', ')
    lines.push(T.temporary[lang](clockShort(until, now, lang), formatSpan(minutes * 60, lang), back))
  }
  if (choice) lines.push(T.willReport[lang])
  const warn = choice ? windowWarning(choice.id, deps.autoCompactWindow(), lang) : null
  if (warn) lines.push(warn)
  return ok(lines.join('\n'))
}

// ---- /model back --------------------------------------------------------------

export async function modelBack(deps: ModelDeps = liveModelDeps, lang: CommandLang = commandLang()): Promise<StepResult> {
  const T = MODEL_TEXT
  const now = deps.now()
  const { state, error } = readHold(deps.holdFile, lang)
  if (error) return fail(T.holdUnreadable[lang](error))
  const base = state?.revert_to ?? deps.configured()
  const measured = deps.measured()
  if (!state && measured && !modelsDiffer(base, measured)) return ok(T.alreadyBase[lang](shortName(measured, deps)))
  const verdict = deps.quiet(now)
  if (!verdict.quiet) {
    if (state) {
      writeHold(deps.holdFile, { ...state, until: now })
      // ok, not fail: the owner's "default" took effect (the revert is armed),
      // so a queued model write must be dropped by withRetry -- measured on the
      // test bot: a queued /gyors survived this reply and would have switched.
      return ok(T.backWhenFree[lang](humanBusy(verdict.reason, lang)))
    }
    return failBusy(T.busySwitch[lang](humanBusy(verdict.reason, lang)))
  }
  const lines: string[] = []
  // An effort-only hold has no model to put back.
  if (!state || state.model !== null) {
    // TYPINGPATHS1114: the same check setModel runs before its send. A hold's
    // revert_to is validated when the hold is read; with no hold the base is
    // the configured model (the app .env), and nothing checked it before it was
    // typed into the session.
    // The value is quoted and cut: it is not a model id, so it is not echoed raw.
    if (!isValidModelId(base)) return fail(T.badConfigId[lang](JSON.stringify(String(base).slice(0, 60))))
    const out = await sendModel(base, deps)
    if (out.rejected !== null) return fail(rejectedText(base, out.rejected, lang))
    if (out.confirmStuck) return fail(confirmStuckText(base, deps, lang))
    const acked = out.acked
    lines.push(`${acked ? T.backAcked[lang](shortName(base, deps)) : T.backSent[lang](shortName(base, deps))}${state ? T.holdCleared[lang] : ''}.`)
  }
  // /model default puts the effort back too, when there is a base to put back.
  if (state?.effort) {
    // A hold written before the auto fallback has no revert_effort: auto too.
    const back = state.revert_effort ?? EFFORT_AUTO
    await deps.send(`/effort ${back}`)
    recordEffortReset(deps, back)
    lines.push(T.effortBack[lang](effortName(back, lang)))
  }
  clearHold(deps.holdFile)
  deps.scheduleExpiry(null)
  return ok(lines.join('\n'))
}

// ---- /model effort ------------------------------------------------------------

export async function setEffort(level: string | undefined, deps: ModelDeps = liveModelDeps, lang: CommandLang = commandLang()): Promise<StepResult> {
  const T = MODEL_TEXT
  const l = (level ?? '').toLowerCase()
  if (!(EFFORT_LEVELS as readonly string[]).includes(l)) return fail(T.effortUsage[lang](EFFORT_LEVELS.join('|')))
  const running = readHold(deps.holdFile, lang).state?.model ?? deps.configured()
  if (!modelSupportsEffort(running)) return fail(T.noEffortSupport[lang](shortName(running, deps)))
  const verdict = deps.quiet(deps.now())
  if (!verdict.quiet) return failBusy(T.busySet[lang](humanBusy(verdict.reason, lang)))
  await deps.send(`/effort ${l}`)
  writeEffortSent(effortSentFileFor(deps.lastSentFile), l, deps.now())
  return ok(T.effortSet[lang](l))
}

// The last /effort sent, for the /model status: the CLI's effort is not in the
// transcript, so without this the status kept saying "nincs beállítva" right
// after a /model effort high (ELSOKOR922 Phase 7 A-smoke). A restart of the
// session resets the CLI's effort -- the reader drops a send older than the
// session.
export const EFFORT_SENT_FILE = join(STORE_DIR, 'main-effort-last-sent.json')

/** The configured effort for the session: AGENT_EFFORT_LEVEL when the main agent runs on its own config dir (that is
 * where the level is written, as env.CLAUDE_CODE_EFFORT_LEVEL), then the dashboard's env, then .claude/settings.json. */
export function readConfiguredEffort(): { value: string; source: string } | null {
  const own = mainAgentConfigDirIfSeparate() !== null ? agentEffortLevel(MAIN_AGENT_ID) : null
  if (own) return { value: own, source: 'AGENT_EFFORT_LEVEL' }
  if (process.env.CLAUDE_CODE_EFFORT_LEVEL) return { value: process.env.CLAUDE_CODE_EFFORT_LEVEL, source: 'env CLAUDE_CODE_EFFORT_LEVEL' }
  try {
    const s = JSON.parse(readFileSync(join(PROJECT_ROOT, '.claude', 'settings.json'), 'utf-8'))
    if (typeof s?.effortLevel === 'string') return { value: s.effortLevel, source: '.claude/settings.json effortLevel' }
  } catch { /* no settings */ }
  return null
}

export function effortSentFileFor(lastSentFile: string): string {
  return join(dirname(lastSentFile), 'main-effort-last-sent.json')
}

export function readEffortSent(file: string, sessionStartMs: number | null): { level: string; at: number } | null {
  try {
    const p = JSON.parse(readFileSync(file, 'utf-8')) as { level?: unknown; at?: unknown }
    if (typeof p.level !== 'string' || typeof p.at !== 'number') return null
    if (sessionStartMs !== null && p.at < sessionStartMs) return null
    return { level: p.level, at: p.at }
  } catch { return null }
}

// Back to the CLI default: forget the marker, so /model no longer names an effort.
function recordEffortReset(deps: ModelDeps, level: string): void {
  const file = effortSentFileFor(deps.lastSentFile)
  if (level === EFFORT_AUTO) {
    try { unlinkSync(file) } catch { /* nothing recorded */ }
  } else {
    writeEffortSent(file, level, deps.now())
  }
}

function writeEffortSent(file: string, level: string, at: number): void {
  try {
    mkdirSync(dirname(file), { recursive: true })
    atomicWriteFileSync(file, JSON.stringify({ level, at }) + '\n')
  } catch (err) {
    logger.warn({ err, file }, 'main-model: effort marker not written')
  }
}

// ---- the sweep (runs on the gate's main sweep) --------------------------------

export type SweepOutcome =
  | 'none' | 'corrupt' | 'verified' | 'mismatch' | 'waiting' | 'cleared-already-base'
  | 'blocked' | 'block-alerted' | 'reverted' | 'confirm-stuck'

let corruptLogged = false

export async function sweepModelHold(nowMs: number, deps: ModelDeps = liveModelDeps, lang: CommandLang = commandLang()): Promise<SweepOutcome> {
  const T = MODEL_TEXT
  const { state, error } = readHold(deps.holdFile, lang)
  if (error) {
    // Corrupt hold: say so, do NOT switch anything (no guessing the base).
    if (!corruptLogged) {
      logger.warn({ file: deps.holdFile, error }, 'main-model: hold file unreadable, no revert (fix or delete the file)')
      corruptLogged = true
    }
    return 'corrupt'
  }
  corruptLogged = false
  if (!state) return 'none'

  let s = state
  let outcome: SweepOutcome = 'waiting'
  if (s.verify_pending && s.model) {
    const measured = deps.measured(Math.floor(s.set_at / 1000))
    if (measured) {
      s = { ...s, verify_pending: false }
      writeHold(deps.holdFile, s)
      if (modelsDiffer(s.model as string, measured)) {
        await deps.notify(T.mismatch[lang](shortName(measured, deps), shortName(s.model, deps), shortName(s.revert_to, deps)))
        outcome = 'mismatch'
      } else {
        // The switch reply already carried the CLI's own acknowledgement; a
        // matching measurement is the expected case and is logged, not sent.
        logger.info({ model: measured }, 'main-model: hold verified by the next turn')
        outcome = 'verified'
      }
    }
  }
  if (nowMs < s.until) return outcome

  // Only a turn written AFTER the switch can prove a respawn put the base model
  // back. The newest line overall may predate the switch (no turn ran during
  // the hold) and then still names the base model -- ELSOKOR922 Phase 7
  // A-smoke: a 3-minute hold "expired, base already running", cleared without
  // sending anything, and opus stayed on.
  const measuredNow = s.revert_to ? deps.measured(Math.floor(s.set_at / 1000)) : null
  if (measuredNow && s.revert_to && !modelsDiffer(s.revert_to, measuredNow) && !s.effort) {
    // A respawn already brought the base model back: only forget the hold.
    clearHold(deps.holdFile)
    logger.info({ model: measuredNow }, 'main-model: hold expired, base model already running (respawn); state cleared')
    return 'cleared-already-base'
  }
  const verdict = deps.quiet(nowMs)
  if (!verdict.quiet) {
    const since = s.blocked_since ?? nowMs
    const alertDue = nowMs - since >= BLOCK_ALERT_MS && s.block_alert_at === null
    writeHold(deps.holdFile, { ...s, blocked_since: since, block_alert_at: alertDue ? nowMs : s.block_alert_at })
    if (alertDue) {
      await deps.notify(T.blockAlert[lang](formatDayClock(s.until, undefined, lang), Math.round((nowMs - since) / 60_000), humanBusy(verdict.reason, lang), shortName(s.revert_to, deps)))
      return 'block-alerted'
    }
    return 'blocked'
  }
  const parts: string[] = []
  if (s.model && s.revert_to) {
    const out = await sendModel(s.revert_to, deps)
    if (out.confirmStuck) {
      // Unattended revert: the dialog would wedge the session with nobody
      // watching. Loud, and no /effort typed into the open dialog. The hold is
      // cleared: answering the dialog completes this very revert.
      clearHold(deps.holdFile)
      deps.scheduleExpiry(null)
      await deps.notify(T.stuckExpired[lang](confirmStuckText(s.revert_to, deps, lang)))
      return 'confirm-stuck'
    }
    const acked = out.acked
    parts.push(acked
      ? T.sweepBackAcked[lang](shortName(s.model, deps), shortName(s.revert_to, deps))
      : T.sweepBackSent[lang](shortName(s.revert_to, deps)))
  }
  if (s.effort) {
    const back = s.revert_effort ?? EFFORT_AUTO
    await deps.send(`/effort ${back}`)
    recordEffortReset(deps, back)
    parts.push(T.sweepEffortBack[lang](effortName(back, lang)))
  }
  clearHold(deps.holdFile)
  deps.scheduleExpiry(null)
  await deps.notify(T.holdExpired[lang](parts.join(' · ')))
  return 'reverted'
}

export function _resetMainModelForTest(): void {
  corruptLogged = false
}

// ---- registration (replaces the A1 "planned" entries by usage) ----------------

// A write refused only because the session was busy is queued, and run at the
// end of the turn (pending-write.ts). The owner asked for exactly this after
// a `/model sonnet keep` was lost to a pane-busy refusal.
function commandName(text: string): string {
  return (text.trim().split(/\s+/)[0] ?? '').toLowerCase()
}

// Same command, or both change the same thing (a queued /gyors that switches
// the model vs a later /model default -- measured on the test bot: the
// same-name rule alone kept /gyors queued against the owner's latest word).
export function supersedes(ranText: string, queuedText: string): boolean {
  if (commandName(ranText) === commandName(queuedText)) return true
  const touchesOf = (t: string): string[] => {
    const p = parseCommand(t.trim())
    return (p && resolveCommand(p.name, p.args)?.touches) || []
  }
  const ran = touchesOf(ranText)
  return touchesOf(queuedText).some(x => ran.includes(x))
}

export function withRetry(text: string, r: StepResult, ctx: PendingOrigin & { now: number; deferWrite?: (text: string) => void }, file: string = PENDING_WRITE_FILE, lang: CommandLang = commandLang()): string {
  // The owner's latest word wins: a write that went through drops an older
  // one still queued for the turn end (measured on the test bot: a queued
  // "/model low 5m" outlived the "/model default" typed after it, and would
  // have fired minutes later).
  if (r.ok) {
    const stale = readPendingWrite(file)
    // Not any write: an unrelated one (/heartbeat) must not drop a queued
    // /model (measured: it did, in the first version of this rule).
    if (stale && supersedes(text, stale.text)) {
      clearPendingWrite(file)
      tellDropped(stale, text)
      logger.info({ dropped: loggedCommand(stale.text), by: loggedCommand(text) }, 'pending-write: dropped, a later write ran')
      return `${r.text}\n${MODEL_TEXT.superseded[lang](stale.text)}`
    }
    return r.text
  }
  if (!r.busy) return r.text
  if (ctx.deferWrite) ctx.deferWrite(text)
  else queuePendingWrite(text, ctx, ctx.now, file)
  return `${r.text} ${MODEL_TEXT.retryLater[lang](Math.round(PENDING_WRITE_TTL_MS / 60_000))}`
}

export function registerModelWriteCommands(lang: CommandLang = commandLang()): void {
  registerCommand({
    name: 'model', kind: 'write', usage: MODEL_TEXT.usageSet[lang](EFFORT_LEVELS.join('|')),
    description: MODEL_TEXT.descSet[lang],
    matches: args => args.length > 0 && !['back', 'default', 'details'].includes(args[0].toLowerCase()),
    touches: ['model'],
    run: async (ctx, args) => ctx.reply(withRetry(`/model ${args.join(' ')}`, await setModel(args), ctx)),
  })
  registerCommand({
    name: 'model', kind: 'write', usage: '/model default', description: MODEL_TEXT.descDefault[lang],
    matches: args => ['back', 'default'].includes(args[0]?.toLowerCase() ?? ''),
    touches: ['model'],
    run: async ctx => ctx.reply(withRetry('/model default', await modelBack(), ctx)),
  })
}
