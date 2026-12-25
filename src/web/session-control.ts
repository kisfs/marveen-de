// /context clear, /new, /clear, owner slash commands (CMD920 3.4).
//
// The same code path as the context-restart gate's soft restart: the gate's
// own quiet checks (gatherGateInputs + decideGate with the token threshold set
// to 0, everything else unchanged and fail-closed), /clear on the send lane,
// and the wake nudge; the SessionStart replay hooks carry the thread. A busy
// session is NOT cleared: a /clear typed into a running turn lands in the
// input box and parks there. The reply points to /runs instead.

import { MAIN_AGENT_ID } from '../config.js'
import { decideGate, type GateInputs, type GateConfig } from '../context-restart-gate.js'
import { gatherGateInputs, performSoftClear, mainSessionName } from './context-restart-gate-runner.js'
import { readContextTokensFromProjectDir } from './active-model.js'
import { configDirFor } from './main-transcript-root.js'
import { PROJECT_ROOT } from '../config.js'
import { formatTokens } from './system-status.js'
import { commandLang, type CommandLang, type Tri } from './command-lang.js'

// LANGDECMD1221: the owner-facing texts of /context clear and of the busy reasons (/model uses them too).
export const SESSION_TEXT = {
  working: { hu: 'épp dolgozik', en: 'is working right now', de: 'arbeitet gerade' },
  turnJustEnded: { hu: 'épp most fejezett be egy kört', en: 'has just finished a round', de: 'hat gerade erst eine Runde beendet' },
  transcriptActive: {
    hu: 'nemrég dolgozott, a törléshez 2 perc csend kell',
    en: 'was working a moment ago; clearing needs 2 quiet minutes',
    de: 'hat eben noch gearbeitet; zum Leeren braucht es 2 ruhige Minuten',
  },
  openQuestion: { hu: 'egy megválaszolatlan kérdésed vár', en: 'has an unanswered question of yours waiting', de: 'hat deine Frage noch nicht beantwortet' },
  childProcess: { hu: 'fut egy háttérfolyamata', en: 'has a background process running', de: 'führt gerade einen Hintergrundprozess aus' },
  hardGuard: {
    hu: 'a kontextus-őr épp újraindítást készít elő',
    en: 'is being prepared for a restart by the context guard',
    de: 'wird gerade vom Context Guard für einen Neustart vorbereitet',
  },
  usageLimited: { hu: 'elérte a használati keretet', en: 'has hit its usage quota', de: 'hat ihr Kontingent ausgeschöpft' },
  busy: { hu: 'foglalt', en: 'is busy', de: 'ist beschäftigt' },
  notCleared: {
    hu: (why: string) => `Nem töröltem: a session ${why}.`,
    en: (why: string) => `Not cleared: the session ${why}.`,
    de: (why: string) => `Nicht geleert: Die Sitzung ${why}.`,
  },
  notMeasurable: { hu: 'nem mérhető', en: 'not measurable', de: 'nicht messbar' },
  afterNotYet: {
    hu: 'még nem mérhető (az új session első köre után látszik)',
    en: 'not measurable yet (shows after the new session\'s first round)',
    de: 'noch nicht messbar (zeigt sich nach der ersten Runde der neuen Sitzung)',
  },
  cleared: {
    hu: (b: string, a: string) => `/clear elküldve, a session újraindult. Kontextus előtte: ${b} · utána: ${a}. A szálat a replay-hookok viszik tovább.`,
    en: (b: string, a: string) => `/clear sent, the session restarted. Context before: ${b} · after: ${a}. The replay hooks carry the thread on.`,
    de: (b: string, a: string) => `/clear gesendet, die Sitzung wurde neu gestartet. Kontext vorher: ${b} · nachher: ${a}. Den Gesprächsfaden führen die Replay-Hooks weiter.`,
  },
} satisfies Record<string, Tri<unknown>>

export type QuietVerdict = { quiet: true } | { quiet: false; reason: string }

// /clear is only safe on a genuinely quiet session: the gate's full condition
// set, minus the threshold (the owner asked for it; size is not the trigger).
// Both owner-command verdicts measure quiet on TURN lines, not on the file
// mtime: the command's own hook-blocked prompt writes bookkeeping lines to the
// transcript at the very moment the (deferred) command runs, and the mtime
// then always read "0s" (ELSOKOR922 Phase 7 A-smoke). Falls back to the mtime
// when the turn measurement is unavailable.
function turnQuietMs(inputs: GateInputs): number | null {
  return inputs.msSinceTurnActivity ?? inputs.msSinceTranscriptWrite
}

export function clearVerdict(inputs: GateInputs, cfg: GateConfig): QuietVerdict {
  const d = decideGate(
    { ...inputs, contextTokens: inputs.contextTokens ?? 0, msSinceTranscriptWrite: turnQuietMs(inputs) },
    { ...cfg, enabled: true, thresholdTokens: 0 },
    null,
  )
  return d.action === 'allow' ? { quiet: true } : { quiet: false, reason: d.reason }
}

// A model switch throws nothing away, so its turn-quiet window is short: it
// only has to cover the moment the pane reads idle between two tool calls of a
// running turn. The gate's 2-minute window (made for /clear) turned every
// /model sent within 2 minutes of a conversation into a refusal.
export const SWITCH_TURN_QUIET_MS = 20_000

// A model switch only needs the pane quiet (idle pane, quiet turn, no live
// child process, no hard-guard phase): unlike /clear it throws nothing
// away, so pending outbound work or an open question do not block it.
// The gate's reasons are for logs ("turn-active (15s ago, need 20s)"); the
// owner reads Telegram (owner feedback 2026-09-24: technical text carries no
// information there).
export function humanBusy(reason: string | undefined, lang: CommandLang = commandLang()): string {
  const r = reason ?? ''
  const T = SESSION_TEXT
  if (r.startsWith('pane-busy') || r.startsWith('pane-')) return T.working[lang]
  if (r.startsWith('turn-active')) return T.turnJustEnded[lang]
  if (r.startsWith('transcript-active')) return T.transcriptActive[lang]
  if (r.startsWith('open-question')) return T.openQuestion[lang]
  if (r.includes('child-process')) return T.childProcess[lang]
  if (r.startsWith('hard-guard')) return T.hardGuard[lang]
  if (r.includes('usage-limited')) return T.usageLimited[lang]
  return r || T.busy[lang]
}

export function switchVerdict(inputs: GateInputs, _cfg: GateConfig): QuietVerdict {
  if (inputs.hardGuardPhase === 'await-handoff' || inputs.hardGuardPhase === 'await-ready') {
    return { quiet: false, reason: `hard-guard-armed (phase: ${inputs.hardGuardPhase})` }
  }
  if (inputs.paneState !== 'idle') return { quiet: false, reason: `pane-${inputs.paneState ?? 'not-capturable'}` }
  if (inputs.paneUsageLimited) return { quiet: false, reason: 'pane-usage-limited' }
  const quietMs = turnQuietMs(inputs)
  if (quietMs === null) return { quiet: false, reason: 'transcript-unreadable' }
  if (quietMs < SWITCH_TURN_QUIET_MS) {
    return { quiet: false, reason: `turn-active (${Math.round(quietMs / 1000)}s ago, need ${SWITCH_TURN_QUIET_MS / 1000}s)` }
  }
  if (inputs.hasChildProcesses !== false) return { quiet: false, reason: inputs.hasChildProcesses === null ? 'child-process-check-failed' : 'live-child-processes' }
  return { quiet: true }
}

export interface SessionControlDeps {
  gather: (name: string, nowMs: number) => { cfg: GateConfig; inputs: GateInputs }
  softClear: (name: string, session: string, nowMs: number, contextTokens: number | null) => Promise<void>
  session: () => string
  contextTokens: () => number | null
}

export const liveDeps: SessionControlDeps = {
  gather: (name, nowMs) => gatherGateInputs(name, nowMs),
  softClear: performSoftClear,
  session: mainSessionName,
  contextTokens: () => readContextTokensFromProjectDir(PROJECT_ROOT, configDirFor(MAIN_AGENT_ID)),
}

export interface ClearResult {
  cleared: boolean
  text: string
  /** Refused only because the session was busy: worth retrying at turn end. */
  busy?: boolean
}

export async function contextClear(nowMs: number, deps: SessionControlDeps = liveDeps, lang: CommandLang = commandLang()): Promise<ClearResult> {
  const T = SESSION_TEXT
  const { cfg, inputs } = deps.gather(MAIN_AGENT_ID, nowMs)
  const verdict = clearVerdict(inputs, cfg)
  const before = inputs.contextTokens
  if (!verdict.quiet) {
    return {
      cleared: false,
      busy: true,
      text: T.notCleared[lang](humanBusy(verdict.reason, lang)),
    }
  }
  await deps.softClear(MAIN_AGENT_ID, deps.session(), nowMs, before)
  const after = deps.contextTokens()
  const beforeTxt = before === null ? T.notMeasurable[lang] : formatTokens(before)
  const afterTxt = after === null ? T.afterNotYet[lang] : formatTokens(after)
  return {
    cleared: true,
    text: T.cleared[lang](beforeTxt, afterTxt),
  }
}
