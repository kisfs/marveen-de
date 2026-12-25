// The owner's own slash commands (CMD920 3.12, ELSOKOR922 spec 5. and D-4).
//
// Two kinds:
//   - actions: steps from a CLOSED action set (model, effort, context clear,
//     message, interrupt, task). The definition is data, the action is code: a new action
//     needs a PR.
//   - prompt: a text template sent into the main session. It goes in through
//     the existing channel-inbound path (agent_messages from the channel
//     coordinator id, drained by the main agent's inbox hook), i.e. framed
//     exactly like an owner message on the channel: no more rights than the
//     owner typing it. Wrapper markers are filtered and the length is capped.
//
// Threat model (honest): there is no hard guarantee inside the container --
// the agent can read the dashboard token and the DB. The defence is against a
// prompt-injected sentence persisted as a definition: (1) the CRUD route
// refuses agent-identified writes; (2) running a prompt command shows
// updated_by / updated_at / the text start; (3) a definition changed since the
// owner last ran it is NOT sent: the bot asks once, and only a repeat within
// the confirm window sends it.
//
// Invalid definitions (unknown action, bad parameter, builtin name clash) are
// found at LOAD time and listed by /commands with the reason, never at call
// time. Builtin names win.

import { existsSync, readFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { logger } from '../logger.js'
import { STORE_DIR, MAIN_AGENT_ID } from '../config.js'
import {
  listCustomCommands,
  countCustomCommands,
  insertCustomCommand,
  markCustomCommandRun,
  getCustomCommand,
  createAgentMessage,
  type CustomCommandRow,
} from '../db.js'
import { COORDINATOR_AGENT_ID } from '../channel-coordinator/ingest.js'
import { atomicWriteFileSync } from './atomic-write.js'
import { normalizePromptText, sanitizePromptText } from './prompt-text-sanitize.js'
import {
  registerCommand,
  unregisterCommand,
  listCommands,
  setInvalidCustomCommands,
  type CommandContext,
  type InvalidCustomCommand,
} from './commands.js'
import { setModel, setEffort, withRetry, EFFORT_LEVELS, type StepResult } from './main-model.js'
import { contextClear } from './session-control.js'
import { mainSessionName, sendInterrupt } from './context-restart-gate-runner.js'
import { capturePane } from './agent-process.js'
import { runScheduledTaskNow } from './schedule-runner.js'

// Claude Code's footer while a turn runs.
const PANE_BUSY_MARK = 'esc to interrupt'
import { formatDayClock } from './system-status.js'
import { commandLang, type CommandLang } from './command-lang.js'

// LANGDECMD1221: every owner-facing text of the custom commands; hu is the original, en the source of de
// (command-lang.ts). The action names (model, effort, message, task, ...) and the field names (value, hold, kind)
// are the definition's own words and stay as they are in every language.
export const CC_TEXT = {
  notFromGromzo: {
    hu: (n: string) => `A /${n} saját szöveges parancs, Gromzóból még nem érhető el. Nem futtattam semmit; Telegramon kiadhatod.`,
    en: (n: string) => `/${n} is a custom text command and is not available from Gromzo yet. Nothing was run; you can send it on Telegram.`,
    de: (n: string) => `/${n} ist ein eigener Textbefehl und in Gromzo noch nicht verfügbar. Es wurde nichts ausgeführt. Über Telegram kannst du ihn senden.`,
  },
  aliasOfClear: { hu: 'a /context clear aliasa', en: 'alias of /context clear', de: 'Alias für /context clear' },
  notObject: { hu: 'a definíció nem objektum', en: 'the definition is not an object', de: 'die Definition ist kein Objekt' },
  badName: {
    hu: 'érvénytelen név (a-z, 0-9, _; betűvel kezdődik; max 32)',
    en: 'invalid name (a-z, 0-9, _; starts with a letter; at most 32)',
    de: 'ungültiger Name (a-z, 0-9, _; beginnt mit einem Buchstaben; höchstens 32 Zeichen)',
  },
  builtinClash: {
    hu: 'beépített parancs neve; a beépített nyer',
    en: 'the name of a built-in command; the built-in wins',
    de: 'Name eines eingebauten Befehls; der eingebaute hat Vorrang',
  },
  promptEmpty: { hu: 'prompt: üres szöveg', en: 'prompt: empty text', de: 'prompt: leerer Text' },
  promptLong: {
    hu: (n: number, max: number) => `prompt: ${n} karakter, a korlát ${max}`,
    en: (n: number, max: number) => `prompt: ${n} characters, the limit is ${max}`,
    de: (n: number, max: number) => `prompt: ${n} Zeichen, erlaubt sind höchstens ${max}`,
  },
  actionsEmpty: { hu: 'actions: üres lépéslista', en: 'actions: empty list of steps', de: 'actions: keine Schritte' },
  actionsMany: {
    hu: (max: number) => `actions: legfeljebb ${max} lépés`,
    en: (max: number) => `actions: at most ${max} steps`,
    de: (max: number) => `actions: höchstens ${max} Schritte`,
  },
  step: { hu: (i: number) => `${i}. lépés`, en: (i: number) => `step ${i}`, de: (i: number) => `Schritt ${i}` },
  unknownAction: { hu: (a: string) => `ismeretlen akció: ${a}`, en: (a: string) => `unknown action: ${a}`, de: (a: string) => `unbekannte Aktion: ${a}` },
  modelNoValue: {
    hu: 'model: hiányzik a value (választás neve)',
    en: 'model: value is missing (the name of a choice)',
    de: 'model: value fehlt (der Name einer Auswahl)',
  },
  modelBadHold: { hu: 'model: érvénytelen hold', en: 'model: invalid hold', de: 'model: ungültiger Wert für hold' },
  effortValue: {
    hu: (l: string) => `effort: value csak ${l} lehet`,
    en: (l: string) => `effort: value can only be ${l}`,
    de: (l: string) => `effort: value darf nur ${l} sein`,
  },
  taskValue: {
    hu: 'task: value egy ütemezett feladat neve (a-z, 0-9, -, _)',
    en: 'task: value is the name of a scheduled task (a-z, 0-9, -, _)',
    de: 'task: value ist der Name einer geplanten Aufgabe (a-z, 0-9, -, _)',
  },
  messageValue: {
    hu: (max: number) => `message: 1-${max} karakter kell`,
    en: (max: number) => `message: needs 1-${max} characters`,
    de: (max: number) => `message: 1 bis ${max} Zeichen nötig`,
  },
  unknownKind: {
    hu: (k: string) => `ismeretlen kind: ${k} (actions | prompt)`,
    en: (k: string) => `unknown kind: ${k} (actions | prompt)`,
    de: (k: string) => `unbekannter Wert für kind: ${k} (actions | prompt)`,
  },
  paneUnreadable: {
    hu: 'a fő session paneljét nem tudtam kiolvasni, nem küldtem Esc-et',
    en: 'I could not read the main session\'s pane, so I did not send Esc',
    de: 'den Pane der Hauptsitzung konnte ich nicht lesen, deshalb kein Esc gesendet',
  },
  nothingRunning: {
    hu: 'nem futott kör, nincs mit megszakítani',
    en: 'no round was running, nothing to interrupt',
    de: 'es lief keine Runde, nichts zu unterbrechen',
  },
  escSent: { hu: 'Esc elküldve, a futó kör megáll', en: 'Esc sent, the running round stops', de: 'Esc gesendet, die laufende Runde hält an' },
  taskNotStarted: {
    hu: (n: string, e: string) => `a(z) ${n} nem indult: ${e}`,
    en: (n: string, e: string) => `${n} did not start: ${e}`,
    de: (n: string, e: string) => `${n} wurde nicht gestartet: ${e}`,
  },
  unknownError: { hu: 'ismeretlen hiba', en: 'unknown error', de: 'unbekannter Fehler' },
  started: { hu: 'elindult', en: 'started', de: 'gestartet' },
  queued: {
    hu: 'foglalt, sorba állt, amint szabad, lefut',
    en: 'busy, queued; it runs as soon as it is free',
    de: 'beschäftigt, eingereiht; läuft, sobald die Sitzung frei ist',
  },
  taskResult: {
    hu: (n: string, p: string) => `${n} ${p}. Az eredményt a feladat maga küldi.`,
    en: (n: string, p: string) => `${n} ${p}. The task sends its result itself.`,
    de: (n: string, p: string) => `${n} ${p}. Das Ergebnis schickt die Aufgabe selbst.`,
  },
  stepOk: { hu: 'kész', en: 'done', de: 'erledigt' },
  stepFailed: { hu: 'HIBA', en: 'ERROR', de: 'FEHLER' },
  stoppedAt: {
    hu: (i: number, done: number, all: number) => `Megállt ${i === 1 || i === 5 ? 'az' : 'a'} ${i}. lépésnél (${done}/${all} kész).`,
    en: (i: number, done: number, all: number) => `Stopped at step ${i} (${done}/${all} done).`,
    de: (i: number, done: number, all: number) => `Bei Schritt ${i} angehalten (${done}/${all} erledigt).`,
  },
  allDone: {
    hu: (n: number) => `Mind a ${n} lépés kész.`,
    en: (n: number) => `All ${n} steps done.`,
    de: (n: number) => `Alle ${n} Schritte erledigt.`,
  },
  neverRun: {
    hu: (n: string) => `a /${n} mostani definícióját még nem futtattad`,
    en: (n: string) => `you have not run the current definition of /${n} yet`,
    de: (n: string) => `die aktuelle Fassung von /${n} hast du noch nie ausgeführt`,
  },
  changedSince: {
    hu: (n: string, at: string) => `a /${n} definíciója a legutóbbi futtatásod óta változott (${at})`,
    en: (n: string, at: string) => `the definition of /${n} has changed since your last run (${at})`,
    de: (n: string, at: string) => `die Definition von /${n} hat sich seit deinem letzten Aufruf geändert (${at})`,
  },
  changedBy: {
    hu: (n: string, by: string, at: string) => `/${n} · módosította: ${by} · ${at}`,
    en: (n: string, by: string, at: string) => `/${n} · changed by: ${by} · ${at}`,
    de: (n: string, by: string, at: string) => `/${n} · geändert von: ${by} · ${at}`,
  },
  // what: 'run' for an actions command, 'send' for a prompt command.
  askAgain: {
    hu: (what: 'run' | 'send', why: string, head: string, shown: string, sec: number) =>
      `NEM ${what === 'send' ? 'küldtem be' : 'futtattam'}: ${why}.\n${head}\n${shown}\nHa így ${what === 'send' ? 'küldjem' : 'futtassam'}, add ki újra ${sec} másodpercen belül.`,
    en: (what: 'run' | 'send', why: string, head: string, shown: string, sec: number) =>
      `NOT ${what === 'send' ? 'sent' : 'run'}: ${why}.\n${head}\n${shown}\nTo ${what === 'send' ? 'send' : 'run'} it as it is, give the command again within ${sec} seconds.`,
    de: (what: 'run' | 'send', why: string, head: string, shown: string, sec: number) =>
      `NICHT ${what === 'send' ? 'gesendet' : 'ausgeführt'}: ${why}.\n${head}\n${shown}\nSoll er so ${what === 'send' ? 'gesendet werden' : 'laufen'}, schick den Befehl innerhalb von ${sec} Sekunden noch einmal.`,
  },
  steps: { hu: (n: number) => `Lépések (${n}):`, en: (n: number) => `Steps (${n}):`, de: (n: number) => `Schritte (${n}):` },
  deleted: {
    hu: (n: string) => `A /${n} közben törlődött.`,
    en: (n: string) => `/${n} was deleted in the meantime.`,
    de: (n: string) => `/${n} wurde inzwischen gelöscht.`,
  },
  unreadable: {
    hu: (n: string) => `A /${n} definíciója olvashatatlan.`,
    en: (n: string) => `The definition of /${n} cannot be read.`,
    de: (n: string) => `Die Definition von /${n} ist nicht lesbar.`,
  },
  fullText: {
    hu: (len: number, body: string) => `Szöveg (${len} karakter, teljes):\n„${body}”`,
    en: (len: number, body: string) => `Text (${len} characters, in full):\n"${body}"`,
    de: (len: number, body: string) => `Text (${len} Zeichen, vollständig):\n„${body}“`,
  },
  tooLong: {
    hu: (len: number, max: number) => `NEM küldtem be: a kész szöveg ${len} karakter, a korlát ${max}.`,
    en: (len: number, max: number) => `NOT sent: the final text is ${len} characters, the limit is ${max}.`,
    de: (len: number, max: number) => `NICHT gesendet: Der fertige Text hat ${len} Zeichen, erlaubt sind höchstens ${max}.`,
  },
  sentToMain: {
    hu: (id: number, head: string, len: number, start: string) =>
      `Beküldve a fő ágensnek (üzenet #${id}, csatorna-bejövő borítékkal; a fő csatornán válaszol).\n${head}\nSzöveg eleje (${len} karakter): „${start}”`,
    en: (id: number, head: string, len: number, start: string) =>
      `Sent to the main agent (message #${id}, in a channel-inbound envelope; it answers on the main channel).\n${head}\nStart of the text (${len} characters): "${start}"`,
    de: (id: number, head: string, len: number, start: string) =>
      `An den Hauptagenten geschickt (Nachricht #${id}, verpackt wie eine eingehende Kanalnachricht; die Antwort kommt im Hauptkanal).\n${head}\nTextanfang (${len} Zeichen): „${start}“`,
  },
  noDescription: { hu: '(nincs leírás)', en: '(no description)', de: '(keine Beschreibung)' },
  badFile: {
    hu: 'commands.json: { "commands": [...] } alak kell',
    en: 'commands.json: the shape must be { "commands": [...] }',
    de: 'commands.json: erwartet wird die Form { "commands": [...] }',
  },
  exists: { hu: 'már létezik', en: 'already exists', de: 'existiert bereits' },
}

export const COMMANDS_JSON = join(STORE_DIR, 'commands.json')
export const PROMPT_MAX_CHARS = 2000
export const MESSAGE_MAX_CHARS = 500
export const MAX_STEPS = 10
export const CONFIRM_WINDOW_MS = 120_000
export const ACTIONS = ['model', 'effort', 'context clear', 'message', 'interrupt', 'task'] as const
export type ActionName = typeof ACTIONS[number]

const NAME_RE = /^[a-z][a-z0-9_]{0,31}$/

export interface ActionStep {
  action: ActionName
  /** model: choice name; effort: level; message: text; task: scheduled task name. */
  value?: string
  /** model only: '4h' | '30m' | 'keep'. */
  hold?: string
}

export interface CommandDefinition {
  name: string
  description: string
  kind: 'actions' | 'prompt'
  /** actions: ActionStep[]; prompt: the template text. */
  body: ActionStep[] | string
  enabled: boolean
}

// The shipped defaults (CMD920 3.12): /new and /clear as /context clear aliases. The description is stored in the
// row at the first import, in the install's command language (LANGDECMD1221); DEFAULT_COMMANDS is the Hungarian set.
export function defaultCommands(lang: CommandLang = commandLang()): CommandDefinition[] {
  return [
    { name: 'new', description: CC_TEXT.aliasOfClear[lang], kind: 'actions', body: [{ action: 'context clear' }], enabled: true },
    { name: 'clear', description: CC_TEXT.aliasOfClear[lang], kind: 'actions', body: [{ action: 'context clear' }], enabled: true },
  ]
}
export const DEFAULT_COMMANDS: CommandDefinition[] = defaultCommands('hu')

export type Validation = { ok: true; def: CommandDefinition } | { ok: false; reason: string }

// Pure: validate an untrusted definition. `builtinNames` are the registered
// builtin command names; a clash is invalid (the builtin wins).
export function validateDefinition(raw: unknown, builtinNames: ReadonlySet<string>, lang: CommandLang = commandLang()): Validation {
  const T = CC_TEXT
  const step = (i: number, why: string) => `${T.step[lang](i)}: ${why}`
  if (!raw || typeof raw !== 'object') return { ok: false, reason: T.notObject[lang] }
  const r = raw as Record<string, unknown>
  const name = typeof r.name === 'string' ? r.name.trim().toLowerCase() : ''
  if (!NAME_RE.test(name)) return { ok: false, reason: T.badName[lang] }
  if (builtinNames.has(name)) return { ok: false, reason: T.builtinClash[lang] }
  const description = typeof r.description === 'string' ? r.description.trim().slice(0, 200) : ''
  const enabled = r.enabled === undefined ? true : r.enabled === true || r.enabled === 1
  if (r.kind === 'prompt') {
    if (typeof r.body !== 'string' || !r.body.trim()) return { ok: false, reason: T.promptEmpty[lang] }
    if (r.body.length > PROMPT_MAX_CHARS) return { ok: false, reason: T.promptLong[lang](r.body.length, PROMPT_MAX_CHARS) }
    return { ok: true, def: { name, description, kind: 'prompt', body: r.body, enabled } }
  }
  if (r.kind === 'actions') {
    if (!Array.isArray(r.body) || r.body.length === 0) return { ok: false, reason: T.actionsEmpty[lang] }
    if (r.body.length > MAX_STEPS) return { ok: false, reason: T.actionsMany[lang](MAX_STEPS) }
    const steps: ActionStep[] = []
    for (const [i, st] of r.body.entries()) {
      const s = st as Record<string, unknown>
      const action = typeof s?.action === 'string' ? s.action.trim().toLowerCase() : ''
      if (!(ACTIONS as readonly string[]).includes(action)) return { ok: false, reason: step(i + 1, T.unknownAction[lang](String(s?.action))) }
      const value = typeof s.value === 'string' ? s.value.trim() : undefined
      if (action === 'model' && !value) return { ok: false, reason: step(i + 1, T.modelNoValue[lang]) }
      if (action === 'model' && s.hold !== undefined && (typeof s.hold !== 'string' || !/^(keep|\d{1,4}[hm]?)$/i.test(s.hold))) {
        return { ok: false, reason: step(i + 1, T.modelBadHold[lang]) }
      }
      if (action === 'effort' && !(EFFORT_LEVELS as readonly string[]).includes(value ?? '')) {
        return { ok: false, reason: step(i + 1, T.effortValue[lang](EFFORT_LEVELS.join('|'))) }
      }
      if (action === 'task' && !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value ?? '')) {
        return { ok: false, reason: step(i + 1, T.taskValue[lang]) }
      }
      if (action === 'message' && (!value || value.length > MESSAGE_MAX_CHARS)) {
        return { ok: false, reason: step(i + 1, T.messageValue[lang](MESSAGE_MAX_CHARS)) }
      }
      steps.push({ action: action as ActionName, value, hold: typeof s.hold === 'string' ? s.hold : undefined })
    }
    return { ok: true, def: { name, description, kind: 'actions', body: steps, enabled } }
  }
  return { ok: false, reason: T.unknownKind[lang](String(r.kind)) }
}

export function rowToRaw(row: CustomCommandRow): Record<string, unknown> {
  let body: unknown = row.body
  if (row.kind === 'actions') {
    try { body = JSON.parse(row.body) } catch { body = null }
  }
  return { name: row.name, description: row.description, kind: row.kind, body, enabled: row.enabled === 1 }
}

export function definitionBody(def: CommandDefinition): string {
  return typeof def.body === 'string' ? def.body : JSON.stringify(def.body)
}

// ---- prompt sanitation --------------------------------------------------------

// The filter itself lives in a leaf module so the recovery brief can share it
// (prompt-text-sanitize.ts); re-exported here for the existing importers.
export { normalizePromptText, sanitizePromptText }

export function renderPrompt(template: string, args: string[]): string {
  const joined = args.join(' ')
  return template.replace(/\$ARGUMENTS|\{\{\s*args\s*\}\}/g, () => joined)
}

// The channel-inbound envelope, like the coordinator's buildHandoffContent: the
// attributes are ours (routing data), only the body is the owner's text.
export function buildOwnerCommandInbound(body: string, ownerId: number, command: string, nowMs: number): string {
  const attrs = [
    'source="owner-command"',
    `chat_id="${ownerId}"`,
    `user_id="${ownerId}"`,
    `ts="${new Date(nowMs).toISOString()}"`,
    'kind="custom-command"',
    `command="/${command}"`,
  ].join(' ')
  return `<channel ${attrs}>\n${body}\n</channel>`
}

// ---- running a command -----------------------------------------------------------

export interface RunDeps {
  model: (args: string[]) => Promise<StepResult>
  effort: (level: string) => Promise<StepResult>
  clear: (nowMs: number) => Promise<StepResult>
  interrupt: () => Promise<StepResult>
  task: (name: string) => Promise<StepResult>
  sendPrompt: (content: string) => number
  getRow: (name: string) => CustomCommandRow | undefined
  markRun: (name: string, runAt: number, definitionAt: number) => void
}

// Escape only when a turn is running: on an idle pane it would clear a
// half-typed input line instead. An unreadable pane is reported, not guessed.
export async function interruptStep(pane: string | null, send: () => Promise<void>): Promise<StepResult> {
  const lang = commandLang()
  if (pane === null) return { ok: false, text: CC_TEXT.paneUnreadable[lang] }
  if (!pane.includes(PANE_BUSY_MARK)) return { ok: true, text: CC_TEXT.nothingRunning[lang] }
  await send()
  return { ok: true, text: CC_TEXT.escSent[lang] }
}

// runScheduledTaskNow already queues a busy session's run (the scheduler's
// pending retry), so a busy result is NOT a failure and needs no withRetry.
// Measured on the test bot: /napindito as a prompt made the model trigger the
// run from inside its own turn, got "busy", and told the owner it had not
// started -- while the queued run fired 19 s later.
export function taskStepText(name: string, r: { ok: boolean; result?: string; error?: string }): StepResult {
  const lang = commandLang()
  if (!r.ok) return { ok: false, text: CC_TEXT.taskNotStarted[lang](name, r.error ?? CC_TEXT.unknownError[lang]) }
  const parts = (r.result ?? '').split(', ').filter(Boolean).map(p => {
    const [agent, how] = p.split(': ')
    if (how === 'fired') return `${agent}: ${CC_TEXT.started[lang]}`
    if (how === 'busy' || how === 'starting' || how === 'first-run' || how === 'respawning') return `${agent}: ${CC_TEXT.queued[lang]}`
    return `${agent}: ${how ?? p}`
  })
  return { ok: true, text: CC_TEXT.taskResult[lang](name, parts.join('; ')) }
}

export const liveRunDeps: RunDeps = {
  model: (args) => setModel(args),
  effort: (level) => setEffort(level),
  clear: async (nowMs) => {
    const r = await contextClear(nowMs)
    return { ok: r.cleared, text: r.text, busy: r.busy }
  },
  task: async (name) => taskStepText(name, await runScheduledTaskNow(name)),
  interrupt: () => interruptStep(capturePane(mainSessionName()), () => sendInterrupt(mainSessionName())),
  sendPrompt: (content) => createAgentMessage(COORDINATOR_AGENT_ID, MAIN_AGENT_ID, content, 'owner custom command').id,
  getRow: getCustomCommand,
  markRun: markCustomCommandRun,
}

/**
 * The text to reply plus `busy` = a step was refused only because the session
 * was busy. Without this the whole custom command reported plain "HIBA" and was
 * lost, while the same write typed as `/model ...` was queued for the end of the
 * turn (measured on the test bot: `/gyors` ran from the queue twice and switched
 * nothing, ELSOKOR922 Phase 7).
 */
export interface ActionsResult {
  text: string
  busy: boolean
}

// Actions run in order; the first failing step stops the rest, and the reply
// says how far it got.
export async function runActions(steps: ActionStep[], nowMs: number, deps: RunDeps): Promise<ActionsResult> {
  const lang = commandLang()
  const lines: string[] = []
  for (const [i, st] of steps.entries()) {
    let r: StepResult
    try {
      // The value may carry the whole /model line ("opus low 4m"), matching the
      // command the owner types; `hold` stays supported as its own field.
      if (st.action === 'model') r = await deps.model([...(st.value ?? '').trim().split(/\s+/).filter(Boolean), ...(st.hold ? [st.hold] : [])])
      else if (st.action === 'effort') r = await deps.effort(st.value ?? '')
      else if (st.action === 'context clear') r = await deps.clear(nowMs)
      else if (st.action === 'interrupt') r = await deps.interrupt()
      else if (st.action === 'task') r = await deps.task(st.value ?? '')
      else r = { ok: true, text: st.value ?? '' }
    } catch (err) {
      r = { ok: false, text: err instanceof Error ? err.message : String(err) }
    }
    lines.push(`${i + 1}. ${st.action}${st.value ? ` ${st.value}` : ''}: ${r.ok ? CC_TEXT.stepOk[lang] : CC_TEXT.stepFailed[lang]}, ${r.text}`)
    if (!r.ok) {
      lines.push(CC_TEXT.stoppedAt[lang](i + 1, i, steps.length))
      return { text: lines.join('\n'), busy: r.busy === true }
    }
  }
  // A command made only of messages is a canned reply: send just its text,
  // not the step report (measured on the test bot: /dashboard answered
  // "1. message X: kész, X / Mind a 1 lépés kész.").
  if (steps.every(st => st.action === 'message')) return { text: steps.map(st => st.value ?? '').join('\n'), busy: false }
  lines.push(CC_TEXT.allDone[lang](steps.length))
  return { text: lines.join('\n'), busy: false }
}

// name -> { definitionAt, expiresAt }: the one-time "changed, send anyway?" ask.
const pendingConfirm = new Map<string, { definitionAt: number; expiresAt: number }>()

// Rows the code itself inserted (importIfEmpty's shipped defaults): no route
// can write this principal (routes/custom-commands.ts updatedByOf), and the
// first edit replaces it, so an untouched default needs no confirmation.
export const SHIPPED_DEFAULT_BY = 'shipped-default'

/**
 * The "definition changed since your last run" gate, for BOTH kinds (#1530
 * review, point 1: it used to exist only for prompts, so a token-only PUT
 * could redefine /clear and the owner's next /clear ran the new steps
 * unasked). The write evidence proves the owner SENT the command; this proves
 * the owner has SEEN what it now does. Returns the ask to reply with, or null
 * when the command may run (a confirmation within the window is consumed).
 */
export function confirmGate(name: string, row: CustomCommandRow, now: number, verb: string, shown: string): string | null {
  if (row.updated_by === SHIPPED_DEFAULT_BY) return null
  const changed = row.last_run_definition_at === null || row.updated_at > row.last_run_definition_at
  if (!changed) return null
  const p = pendingConfirm.get(name)
  if (p && p.definitionAt === row.updated_at && p.expiresAt >= now) {
    pendingConfirm.delete(name)
    return null
  }
  pendingConfirm.set(name, { definitionAt: row.updated_at, expiresAt: now + CONFIRM_WINDOW_MS })
  const lang = commandLang()
  const why = row.last_run_definition_at === null
    ? CC_TEXT.neverRun[lang](name)
    : CC_TEXT.changedSince[lang](name, formatDayClock(row.updated_at, undefined, lang))
  const head = CC_TEXT.changedBy[lang](name, row.updated_by, formatDayClock(row.updated_at, undefined, lang))
  // verb: the Hungarian word the callers pass ('küldtem be' for a prompt, 'futtattam' for actions); it picks the kind.
  return CC_TEXT.askAgain[lang](verb === 'küldtem be' ? 'send' : 'run', why, head, shown, CONFIRM_WINDOW_MS / 1000)
}

/** Every step, in full: what the owner confirms is what runs. */
export function stepsText(steps: ActionStep[]): string {
  return `${CC_TEXT.steps[commandLang()](steps.length)}\n` + steps.map((st, i) => `${i + 1}. ${st.action}${st.value ? ` ${st.value}` : ''}${st.hold ? ` ${st.hold}` : ''}`).join('\n')
}

/**
 * An `actions` command, behind the same confirmation as a prompt. The steps
 * that run are the ones on the row the gate just showed.
 */
export async function runActionsCommand(name: string, ctx: CommandContext, deps: RunDeps): Promise<ActionsResult> {
  const row = deps.getRow(name)
  const lang = commandLang()
  if (!row) return { text: CC_TEXT.deleted[lang](name), busy: false }
  let steps: ActionStep[]
  try { steps = JSON.parse(row.body) as ActionStep[] } catch { return { text: CC_TEXT.unreadable[lang](name), busy: false } }
  const ask = confirmGate(name, row, ctx.now, 'futtattam', stepsText(steps))
  if (ask) return { text: ask, busy: false }
  // Marked before the steps: a busy step queues the command for the turn end,
  // and that re-run must not ask again for what the owner just confirmed.
  deps.markRun(name, ctx.now, row.updated_at)
  return runActions(steps, ctx.now, deps)
}

export function _resetCustomCommandsForTest(): void {
  pendingConfirm.clear()
}

export async function runPrompt(
  name: string, args: string[], ctx: CommandContext, deps: RunDeps,
): Promise<string> {
  const row = deps.getRow(name)
  const lang = commandLang()
  if (!row) return CC_TEXT.deleted[lang](name)
  const now = ctx.now
  const head = CC_TEXT.changedBy[lang](name, row.updated_by, formatDayClock(row.updated_at, undefined, lang))
  // The whole text and its length: a preview cut at 160 characters let the
  // rest of a 2000-character body be confirmed unseen (#1530 review, point 2).
  const ask = confirmGate(name, row, now, 'küldtem be', CC_TEXT.fullText[lang](row.body.length, row.body))
  if (ask) return ask
  const text = sanitizePromptText(renderPrompt(row.body, args))
  if (text.length > PROMPT_MAX_CHARS * 2) return CC_TEXT.tooLong[lang](text.length, PROMPT_MAX_CHARS * 2)
  const msgId = deps.sendPrompt(buildOwnerCommandInbound(text, ctx.ownerId, name, now))
  deps.markRun(name, now, row.updated_at)
  return CC_TEXT.sentToMain[lang](msgId, head, text.length, text.replace(/\s+/g, ' ').trim().slice(0, 160))
}

export const promptNotFromGromzo = (name: string): string => CC_TEXT.notFromGromzo[commandLang()](name)

// ---- load / import / export -----------------------------------------------------

export function touchesOfSteps(def: CommandDefinition): Array<'model' | 'context'> {
  if (def.kind !== 'actions') return []
  const out = new Set<'model' | 'context'>()
  for (const st of def.body as ActionStep[]) {
    if (st.action === 'model' || st.action === 'effort') out.add('model')
    if (st.action === 'context clear') out.add('context')
  }
  return [...out]
}

let registeredCustom: string[] = []

function builtinNames(): Set<string> {
  return new Set(listCommands().filter(e => e.source !== 'custom').map(e => e.name))
}

// (Re)load every definition from the DB into the command registry. Invalid
// ones are listed (with the reason) for /commands and logged.
export function loadCustomCommands(deps: RunDeps = liveRunDeps, rows: CustomCommandRow[] = listCustomCommands()): { loaded: string[]; invalid: InvalidCustomCommand[] } {
  for (const u of registeredCustom) unregisterCommand(u)
  registeredCustom = []
  const builtins = builtinNames()
  const invalid: InvalidCustomCommand[] = []
  const loaded: string[] = []
  for (const row of rows) {
    const v = validateDefinition(rowToRaw(row), builtins)
    if (!v.ok) {
      invalid.push({ name: row.name, reason: v.reason })
      continue
    }
    if (!v.def.enabled) continue
    const def = v.def
    const usage = `/${def.name}`
    registerCommand({
      name: def.name,
      kind: 'write',
      source: 'custom',
      usage,
      touches: touchesOfSteps(def),
      description: `${def.description || CC_TEXT.noDescription[commandLang()]} [${def.kind}]`,
      run: async (ctx, args) => {
        if (def.kind === 'actions') {
          const r = await runActionsCommand(def.name, ctx, deps)
          // A busy step queues the WHOLE command for the end of the turn, the
          // same way a typed `/model ...` is queued -- rerunning it from the
          // start is right here: the steps are the owner's own definition.
          await ctx.reply(withRetry(usage, { ok: !r.busy, text: r.text, busy: r.busy }, ctx))
        }
        // GSLASHCMD1222 (A4): a prompt goes in as a Telegram message of the owner, and its answer would go there too.
        else if (ctx.channel === 'gromzo') await ctx.reply(promptNotFromGromzo(def.name))
        else await ctx.reply(await runPrompt(def.name, args, ctx, deps))
      },
    })
    registeredCustom.push(usage)
    loaded.push(def.name)
  }
  setInvalidCustomCommands(invalid)
  if (invalid.length) logger.warn({ invalid }, 'custom-commands: invalid definitions skipped (listed by /commands)')
  return { loaded, invalid }
}

export interface ImportResult {
  imported: number
  skipped: InvalidCustomCommand[]
  source: 'commands.json' | 'defaults' | 'none'
}

// Import into an EMPTY table only (never merges over edited rows). Missing
// file on an empty table -> the shipped defaults (/new, /clear).
export function importIfEmpty(file: string = COMMANDS_JSON): ImportResult {
  if (countCustomCommands() > 0) return { imported: 0, skipped: [], source: 'none' }
  let defs: unknown[]
  let source: ImportResult['source']
  if (existsSync(file)) {
    const parsed = JSON.parse(readFileSync(file, 'utf-8')) as { commands?: unknown }
    if (!parsed || !Array.isArray(parsed.commands)) throw new Error(CC_TEXT.badFile[commandLang()])
    defs = parsed.commands
    source = 'commands.json'
  } else {
    defs = defaultCommands()
    source = 'defaults'
  }
  return { ...importDefinitions(defs, source === 'commands.json' ? 'import:commands.json' : SHIPPED_DEFAULT_BY), source }
}

export function importDefinitions(defs: unknown[], updatedBy: string): { imported: number; skipped: InvalidCustomCommand[] } {
  const builtins = builtinNames()
  const skipped: InvalidCustomCommand[] = []
  let imported = 0
  for (const raw of defs) {
    const v = validateDefinition(raw, builtins)
    const name = (raw as { name?: unknown })?.name
    if (!v.ok) {
      skipped.push({ name: typeof name === 'string' ? name : '?', reason: v.reason })
      continue
    }
    if (getCustomCommand(v.def.name)) {
      skipped.push({ name: v.def.name, reason: CC_TEXT.exists[commandLang()] })
      continue
    }
    insertCustomCommand({ name: v.def.name, description: v.def.description, kind: v.def.kind, body: definitionBody(v.def), enabled: v.def.enabled, updatedBy })
    imported++
  }
  return { imported, skipped }
}

export function exportDefinitions(): { commands: Array<Record<string, unknown>> } {
  return { commands: listCustomCommands().map(rowToRaw) }
}

export function writeExport(file: string = COMMANDS_JSON): void {
  mkdirSync(dirname(file), { recursive: true })
  atomicWriteFileSync(file, JSON.stringify(exportDefinitions(), null, 2) + '\n')
}

// Startup: import into an empty table, then load. Never throws: a broken
// commands.json is logged and the table stays empty (the builtins still work).
export function initCustomCommands(): void {
  try {
    const r = importIfEmpty()
    if (r.imported || r.skipped.length) logger.info({ source: r.source, imported: r.imported, skipped: r.skipped }, 'custom-commands: imported into the empty table')
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'custom-commands: import failed, table left as is')
  }
  try {
    loadCustomCommands()
  } catch (err) {
    logger.warn({ err }, 'custom-commands: load failed')
  }
}
