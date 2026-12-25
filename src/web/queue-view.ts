// /queue and /runs collectors (CMD920 3.6, 3.7 -- read side only).
//
// /queue: what waits for the owner first (it is what stands still), what
// starts by itself last. Every block is fault-isolated, and an empty block is
// printed as "nincs": a vanished block would suggest such rows do not exist.
//
// /runs: the running round is MEASURED from the transcript, not guessed from
// pane text -- the last real prompt, the tool calls since, and every unpaired
// tool_use (no tool_result yet). A Task's sub-agent works in its own
// transcript (<session>/subagents/*.jsonl); its open calls are listed one
// level deeper.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { PROJECT_ROOT, MAIN_AGENT_ID } from '../config.js'
import {
  getDb,
  listApprovals,
  listPendingTaskRetries,
  getDispatchedPendingStats,
} from '../db.js'
import { projectsDirFor } from './active-model.js'
import { configDirFor } from './main-transcript-root.js'
import { readGateConfig } from './context-restart-gate-store.js'
import { listScheduledTasks } from './scheduled-tasks-io.js'
import { computeNextRun } from './cron.js'
import { formatDayClock, formatDuration, formatSpan } from './system-status.js'
import { openQuestionIgnoringCommands } from './open-question.js'
import { commandLang, type CommandLang, type Tri } from './command-lang.js'

// LANGDECMD1221: the owner-facing texts of /queue and /runs.
export const QUEUE_TEXT = {
  error: { hu: (e: string) => `hiba (${e})`, en: (e: string) => `error (${e})`, de: (e: string) => `Fehler (${e})` },
  none: { hu: 'nincs', en: 'none', de: 'nichts' },
  more: { hu: (n: number) => `+${n} további`, en: (n: number) => `+${n} more`, de: (n: number) => `+${n} weitere` },
  mainNoTranscript: {
    hu: 'fő session: nem mérhető (nincs transzkript)',
    en: 'main session: not measurable (no transcript)',
    de: 'Hauptsitzung: nicht messbar (kein Transkript)',
  },
  mainIdle: { hu: 'fő session: tétlen, nincs futó kör', en: 'main session: idle, no round running', de: 'Hauptsitzung: im Leerlauf, keine Runde läuft' },
  mainRunning: {
    hu: (since: string, calls: number, open: number, sent: boolean, prompt: string) =>
      `fő session: fut${since ? `, ${since}` : ''} · ${calls} hívás · ${open} nyitott · üzenet ${sent ? 'ment ki' : 'még nem ment ki'} · „${prompt}”`,
    en: (since: string, calls: number, open: number, sent: boolean, prompt: string) =>
      `main session: running${since ? `, started ${since}` : ''} · ${calls} call${calls === 1 ? '' : 's'} · ${open} open · ${sent ? 'a message went out' : 'no message sent yet'} · “${prompt}”`,
    de: (since: string, calls: number, open: number, sent: boolean, prompt: string) =>
      `Hauptsitzung: läuft${since ? `, gestartet ${since}` : ''} · ${calls} ${calls === 1 ? 'Aufruf' : 'Aufrufe'} · ${open} offen · ${sent ? 'Nachricht ist raus' : 'noch keine Nachricht raus'} · „${prompt}“`,
  },
  taskLine: {
    hu: (name: string, agent: string, at: string, ago: string) => `${name} (${agent}) · indítva ${at}, ${ago} · nincs lezárva`,
    en: (name: string, agent: string, at: string, ago: string) => `${name} (${agent}) · started ${at}, ${ago} · not closed`,
    de: (name: string, agent: string, at: string, ago: string) => `${name} (${agent}) · gestartet ${at}, ${ago} · nicht abgeschlossen`,
  },
  noOpenTask: { hu: 'ütemezett kör: nincs nyitott', en: 'scheduled rounds: none open', de: 'geplante Läufe: keiner offen' },
  details: { hu: 'Részletek: /runs <n>', en: 'Details: /runs <n>', de: 'Details: /runs <n>' },
  prompt: { hu: (p: string) => `Prompt: ${p}`, en: (p: string) => `Prompt: ${p}`, de: (p: string) => `Prompt: ${p}` },
  openCalls: { hu: 'Futó hívások:', en: 'Running calls:', de: 'Laufende Aufrufe:' },
  noRound: { hu: (n: number) => `Nincs ${n}. kör. Lásd /runs.`, en: (n: number) => `There is no run ${n}. See /runs.`, de: (n: number) => `Einen Lauf ${n} gibt es nicht. Siehe /runs.` },
  started: { hu: (at: string, ago: string) => `indítva ${at}, ${ago}`, en: (at: string, ago: string) => `started ${at}, ${ago}`, de: (at: string, ago: string) => `gestartet ${at}, ${ago}` },
  outputOpen: { hu: 'kimenet: még nincs lezárva (task_runs)', en: 'outcome: not closed yet (task_runs)', de: 'Ergebnis: noch nicht abgeschlossen (task_runs)' },
  mainCalls: { hu: 'a fő session futó hívásai: /runs 1', en: 'the main session\'s running calls: /runs 1', de: 'laufende Aufrufe der Hauptsitzung: /runs 1' },
  agentNotRead: { hu: 'az ágens transzkriptje itt nem olvasott', en: 'this agent\'s transcript is not read here', de: 'das Transkript dieses Agenten wird hier nicht gelesen' },
  qQuestion: { hu: 'VÁLASZRA VÁRÓ KÉRDÉS', en: 'QUESTION AWAITING AN ANSWER', de: 'OFFENE FRAGE' },
  openQuestion: { hu: (id: number | string) => `nyitott bejövő kérdés (üzenet ${id})`, en: (id: number | string) => `open incoming question (message ${id})`, de: (id: number | string) => `offene eingehende Frage (Nachricht ${id})` },
  qApproval: { hu: 'JÓVÁHAGYÁS', en: 'APPROVALS', de: 'FREIGABEN' },
  noWindow: { hu: 'ablak nélkül', en: 'no time limit', de: 'ohne Frist' },
  expired: { hu: 'LEJÁRT', en: 'EXPIRED', de: 'ABGELAUFEN' },
  left: { hu: (s: string) => `még ${s}`, en: (s: string) => `${s} left`, de: (s: string) => `noch ${s}` },
  qInbox: { hu: 'INBOX (fő ágens)', en: 'INBOX (main agent)', de: 'POSTEINGANG (Hauptagent)' },
  inbox: {
    hu: (n: number, at: string) => `${n} feldolgozatlan üzenet, legrégebbi ${at}`,
    en: (n: number, at: string) => `${n} unprocessed message${n === 1 ? '' : 's'}, oldest ${at}`,
    de: (n: number, at: string) => `${n} unbearbeitete ${n === 1 ? 'Nachricht' : 'Nachrichten'}, die älteste vom ${at}`,
  },
  qInterAgent: { hu: 'INTER-AGENT (válaszra vár)', en: 'INTER-AGENT (awaiting a reply)', de: 'ZWISCHEN AGENTEN (wartet auf Antwort)' },
  interAgent: {
    hu: (n: number, stale: boolean) => `${n} kiküldött üzenet válaszra vár${stale ? ' (és van elavult is)' : ''}`,
    en: (n: number, stale: boolean) => `${n} sent message${n === 1 ? '' : 's'} awaiting a reply${stale ? ' (some are stale)' : ''}`,
    de: (n: number, stale: boolean) => `${n} ${n === 1 ? 'gesendete Nachricht wartet' : 'gesendete Nachrichten warten'} auf Antwort${stale ? ' (darunter auch veraltete)' : ''}`,
  },
  qRunning: { hu: 'FOLYAMATBAN', en: 'IN PROGRESS', de: 'LÄUFT GERADE' },
  qRetry: { hu: 'ÚJRAPRÓBÁLÁS', en: 'RETRIES', de: 'WIEDERHOLUNGEN' },
  retry: {
    hu: (n: number, at: string) => `${n}. próba · utolsó ${at}`,
    en: (n: number, at: string) => `attempt ${n} · last ${at}`,
    de: (n: number, at: string) => `${n}. Versuch · zuletzt ${at}`,
  },
  qScheduled: { hu: 'ÜTEMEZETT (következő 5)', en: 'SCHEDULED (next 5)', de: 'GEPLANT (nächste 5)' },
} satisfies Record<string, Tri<unknown>>

export const MAX_LISTED_CALLS = 5

export interface QueueBlock {
  title: string
  lines: string[]
  error?: string
}

export function formatBlocks(blocks: QueueBlock[], lang: CommandLang = commandLang()): string {
  const out: string[] = []
  for (const b of blocks) {
    if (out.length) out.push('')
    out.push(b.title)
    if (b.error) out.push(QUEUE_TEXT.error[lang](b.error))
    else if (b.lines.length === 0) out.push(QUEUE_TEXT.none[lang])
    else out.push(...b.lines)
  }
  return out.join('\n')
}

export function collectBlock(title: string, fn: () => string[]): QueueBlock {
  try {
    return { title, lines: fn() }
  } catch (err) {
    return { title, lines: [], error: err instanceof Error ? err.message : String(err) }
  }
}

function msOf(v: number): number {
  return v > 1e12 ? v : v * 1000
}

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? `${one.slice(0, n)}…` : one
}

// ---- transcript: the running round -----------------------------------------

const SECRETISH = /((?:token|secret|password|passwd|api[_-]?key|authorization)\s*[=:]\s*)(\S+)/gi

export function callPreview(name: string, input: unknown): string {
  let s = ''
  if (input && typeof input === 'object') {
    const o = input as Record<string, unknown>
    const pick = o.command ?? o.file_path ?? o.pattern ?? o.description ?? o.prompt ?? o.url
      ?? Object.values(o).find(v => typeof v === 'string')
    if (typeof pick === 'string') s = pick
  }
  s = s.replace(SECRETISH, '$1[REDACTED]')
  return s ? `${name}: ${clip(s, 60)}` : name
}

export interface OpenCall {
  id: string
  name: string
  preview: string
  at: number | null
  /** Open calls inside this call's sub-agent transcript (Task / Agent). */
  children: OpenCall[]
}

export interface RoundSummary {
  /** true when the last turn ended and nothing is pending. */
  idle: boolean
  prompt: string | null
  promptAt: number | null
  toolCalls: number
  open: OpenCall[]
  messageSent: boolean
}

interface Entry {
  type?: string
  isMeta?: boolean
  timestamp?: string
  message?: { role?: string; content?: unknown; stop_reason?: string | null }
}

function parseLines(lines: string[]): Entry[] {
  const out: Entry[] = []
  for (const l of lines) {
    const t = l.trim()
    if (!t) continue
    try { out.push(JSON.parse(t) as Entry) } catch { /* malformed line */ }
  }
  return out
}

function blocksOf(e: Entry): Array<Record<string, unknown>> {
  const c = e.message?.content
  return Array.isArray(c) ? c.filter((b): b is Record<string, unknown> => !!b && typeof b === 'object') : []
}

function promptTextOf(e: Entry): string | null {
  if (e.type !== 'user' || e.isMeta) return null
  const c = e.message?.content
  if (typeof c === 'string') return c
  const blocks = blocksOf(e)
  if (blocks.some(b => b.type === 'tool_result')) return null
  const text = blocks.find(b => b.type === 'text' && typeof b.text === 'string')
  return text ? String(text.text) : null
}

const SENDING_TOOLS = /(^|__)(reply|notifyChannel|send_message|sendMessage)$/

// Pure: summarize the current (last) round of a transcript.
export function summarizeRound(lines: string[], subagentLines: Record<string, string[]> = {}): RoundSummary {
  const entries = parseLines(lines)
  let start = -1
  for (let i = entries.length - 1; i >= 0; i--) {
    if (promptTextOf(entries[i]) !== null) { start = i; break }
  }
  const round = start >= 0 ? entries.slice(start) : entries
  const uses = new Map<string, { name: string; input: unknown; at: number | null }>()
  const results = new Set<string>()
  let toolCalls = 0
  let messageSent = false
  for (const e of round) {
    for (const b of blocksOf(e)) {
      if (b.type === 'tool_use' && typeof b.id === 'string') {
        toolCalls++
        const name = typeof b.name === 'string' ? b.name : '?'
        if (SENDING_TOOLS.test(name)) messageSent = true
        const at = e.timestamp ? Date.parse(e.timestamp) : NaN
        uses.set(b.id, { name, input: b.input, at: Number.isFinite(at) ? at : null })
      } else if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
        results.add(b.tool_use_id)
      }
    }
  }
  const open: OpenCall[] = []
  for (const [id, u] of uses) {
    if (results.has(id)) continue
    const children: OpenCall[] = []
    if (u.name === 'Task' || u.name === 'Agent') {
      for (const sub of Object.values(subagentLines)) {
        children.push(...summarizeRound(sub).open)
      }
    }
    open.push({ id, name: u.name, preview: callPreview(u.name, u.input), at: u.at, children })
  }
  const last = [...entries].reverse().find(e => e.type === 'assistant')
  const lastStop = last?.message?.stop_reason ?? null
  const idle = open.length === 0 && (lastStop === 'end_turn' || lastStop === 'stop_sequence' || start < 0)
  const promptAt = start >= 0 && entries[start].timestamp ? Date.parse(entries[start].timestamp!) : NaN
  return {
    idle,
    prompt: start >= 0 ? promptTextOf(entries[start]) : null,
    promptAt: Number.isFinite(promptAt) ? promptAt : null,
    toolCalls,
    open,
    messageSent,
  }
}

export function formatOpenCalls(calls: OpenCall[], now: number, indent = '', lang: CommandLang = commandLang()): string[] {
  const out: string[] = []
  for (const c of calls.slice(0, MAX_LISTED_CALLS)) {
    const age = c.at !== null ? ` (${formatDuration(Math.floor((now - c.at) / 1000), lang)})` : ''
    out.push(`${indent}- ${c.preview}${age}`)
    if (c.children.length) out.push(...formatOpenCalls(c.children, now, `${indent}  `, lang))
  }
  if (calls.length > MAX_LISTED_CALLS) out.push(`${indent}${QUEUE_TEXT.more[lang](calls.length - MAX_LISTED_CALLS)}`)
  return out
}

function mainTranscript(): { file: string; subagents: Record<string, string[]> } | null {
  const dir = projectsDirFor(PROJECT_ROOT, configDirFor(MAIN_AGENT_ID))
  if (!existsSync(dir)) return null
  const files = readdirSync(dir)
    .filter(f => f.endsWith('.jsonl'))
    .map(f => ({ f, m: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.m - a.m)
  if (!files.length) return null
  const file = join(dir, files[0].f)
  const subDir = join(dir, basename(files[0].f, '.jsonl'), 'subagents')
  const subagents: Record<string, string[]> = {}
  if (existsSync(subDir)) {
    const cutoff = Date.now() - 6 * 3600_000
    for (const f of readdirSync(subDir)) {
      if (!f.endsWith('.jsonl')) continue
      const p = join(subDir, f)
      if (statSync(p).mtimeMs < cutoff) continue
      subagents[f] = readFileSync(p, 'utf-8').split('\n')
    }
  }
  return { file, subagents }
}

export function readMainRound(): RoundSummary | null {
  const t = mainTranscript()
  if (!t) return null
  return summarizeRound(readFileSync(t.file, 'utf-8').split('\n'), t.subagents)
}

export interface InFlightTaskRun {
  name: string
  agent: string
  ts: number
}

export function listInFlightTaskRuns(now = Date.now()): InFlightTaskRun[] {
  return getDb().prepare(
    `SELECT name, agent, ts FROM task_runs
      WHERE completed_at IS NULL AND status IN ('fired','fired_late') AND ts >= ?
      ORDER BY ts DESC`,
  ).all(now - 24 * 3600_000) as InFlightTaskRun[]
}

export interface RunsView {
  main: RoundSummary | null
  tasks: InFlightTaskRun[]
}

export function collectRuns(now = Date.now()): RunsView {
  return { main: readMainRound(), tasks: listInFlightTaskRuns(now) }
}

function mainRoundLine(r: RoundSummary | null, now: number, lang: CommandLang): string {
  const T = QUEUE_TEXT
  if (!r) return T.mainNoTranscript[lang]
  if (r.idle) return T.mainIdle[lang]
  const since = r.promptAt !== null ? formatDuration(Math.floor((now - r.promptAt) / 1000), lang) : ''
  return T.mainRunning[lang](since, r.toolCalls, r.open.length, r.messageSent, clip(r.prompt ?? '', 50))
}

export function formatRunsList(v: RunsView, now = Date.now(), lang: CommandLang = commandLang()): string {
  const T = QUEUE_TEXT
  const lines = [`1. ${mainRoundLine(v.main, now, lang)}`]
  v.tasks.forEach((t, i) => {
    lines.push(`${i + 2}. ${T.taskLine[lang](t.name, t.agent, formatDayClock(t.ts, undefined, lang), formatDuration(Math.floor((now - t.ts) / 1000), lang))}`)
  })
  if (v.tasks.length === 0) lines.push(T.noOpenTask[lang])
  lines.push('', T.details[lang])
  return lines.join('\n')
}

export function formatRunDetail(v: RunsView, n: number, now = Date.now(), lang: CommandLang = commandLang()): string {
  const T = QUEUE_TEXT
  if (n === 1) {
    const r = v.main
    const head = mainRoundLine(r, now, lang)
    if (!r || r.idle) return head
    const out = [head, '', T.prompt[lang](clip(r.prompt ?? '', 300)), '', T.openCalls[lang]]
    out.push(...(r.open.length ? formatOpenCalls(r.open, now, '', lang) : [T.none[lang]]))
    return out.join('\n')
  }
  const t = v.tasks[n - 2]
  if (!t) return T.noRound[lang](n)
  return [
    `${t.name} (${t.agent})`,
    T.started[lang](formatDayClock(t.ts, undefined, lang), formatDuration(Math.floor((now - t.ts) / 1000), lang)),
    T.outputOpen[lang],
    t.agent === MAIN_AGENT_ID ? T.mainCalls[lang] : T.agentNotRead[lang],
  ].join('\n')
}

// ---- /queue -----------------------------------------------------------------

export function collectQueue(now = Date.now(), lang: CommandLang = commandLang()): QueueBlock[] {
  const T = QUEUE_TEXT
  const nowSec = Math.floor(now / 1000)
  const day = (ms: number) => formatDayClock(ms, undefined, lang)
  return [
    collectBlock(T.qQuestion[lang], () => {
      const id = openQuestionIgnoringCommands(MAIN_AGENT_ID)
      return id === null ? [] : [T.openQuestion[lang](id)]
    }),
    collectBlock(T.qApproval[lang], () => listApprovals({ status: 'pending', limit: 20 }).map(a => {
      const win = a.timeout_at === null ? T.noWindow[lang]
        : a.timeout_at <= nowSec ? T.expired[lang] : T.left[lang](formatSpan(a.timeout_at - nowSec, lang))
      return `${a.id.slice(0, 8)} · ${a.category} · ${clip(a.action_description, 60)} · ${win}`
    })),
    collectBlock(T.qInbox[lang], () => {
      const r = getDb().prepare(
        `SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM agent_messages WHERE to_agent = ? AND status = 'pending'`,
      ).get(MAIN_AGENT_ID) as { n: number; oldest: number | null }
      return r.n > 0 ? [T.inbox[lang](r.n, day(msOf(r.oldest ?? 0)))] : []
    }),
    collectBlock(T.qInterAgent[lang], () => {
      const gate = readGateConfig(MAIN_AGENT_ID)
      const s = getDispatchedPendingStats(MAIN_AGENT_ID, now, gate.staleCutoffMs)
      if (s.count === 0 && !s.hasStale) return []
      return [T.interAgent[lang](s.count, s.hasStale)]
    }),
    collectBlock(T.qRunning[lang], () => {
      const v = collectRuns(now)
      const lines: string[] = []
      if (v.main && !v.main.idle) lines.push(mainRoundLine(v.main, now, lang))
      for (const t of v.tasks) lines.push(`${t.name} (${t.agent}) · ${formatDuration(Math.floor((now - t.ts) / 1000), lang)}`)
      return lines
    }),
    collectBlock(T.qRetry[lang], () => listPendingTaskRetries().map(r =>
      `${r.task_name} (${r.agent_name}) · ${T.retry[lang](r.attempt_count, day(msOf(r.last_attempt)))}${r.last_reason ? ` · ${clip(r.last_reason, 60)}` : ''}`,
    )),
    collectBlock(T.qScheduled[lang], () => {
      const next: Array<{ name: string; at: number }> = []
      for (const t of listScheduledTasks()) {
        if (!t.enabled) continue
        try { next.push({ name: t.name, at: computeNextRun(t.schedule) * 1000 }) } catch { /* invalid cron */ }
      }
      return next.sort((a, b) => a.at - b.at).slice(0, 5).map(x => `${day(x.at)} ${x.name}`)
    }),
  ]
}
