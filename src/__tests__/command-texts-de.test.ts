// LANGDECMD1221: the owner's slash-command replies on the German edition. With AGENT_TEXT_LANG=de no reply, help line,
// /status row or Telegram greeting carries Hungarian text; without the key (every other install) they stay Hungarian,
// byte for byte as before. Every table entry has its three languages.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const env = vi.hoisted(() => ({ lang: undefined as string | undefined }))
vi.mock('../env.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../env.js')>()
  return {
    ...real,
    readEnvFile: (keys?: string[]) => (keys?.includes('AGENT_TEXT_LANG')
      ? (env.lang ? { AGENT_TEXT_LANG: env.lang } : {})
      : real.readEnvFile(keys)),
  }
})

const { commandLang } = await import('../web/command-lang.js')
const { CMD_TEXT, registerCommand, renderHelp, dispatchCommand, clearCommandsForTest, commandHelpText } = await import('../web/commands.js')
const { TOPIC_TEXT, topicHelpText, topicListText } = await import('../web/topic-commands.js')
const { TG_TEXT } = await import('../web/telegram.js')
const { PENDING_TEXT } = await import('../web/pending-write.js')
const { CC_TEXT, validateDefinition, runActions, stepsText, defaultCommands, DEFAULT_COMMANDS } = await import('../web/custom-commands.js')
const { STATUS_LABEL, statusLabel, huStatusLabel } = await import('../web/status-labels.js')
const {
  STATUS_TEXT, GROMZO_STATE_TEXT, PATCH_TEXT, NOT_MEASURABLE, ALL_PLUGIN_PATCHES, formatSystemStatus, getSystemStatus, liveBlockSpecs,
  formatDuration, formatSpan, notMeasurable, taskRunsMeasure, quotaMeasure,
} = await import('../web/system-status.js')
const {
  BUILTIN_TEXT, BUILTIN_REGISTRY_TEXT, boardHelpLines, registerBuiltinCommands, modelSummary, modelHelpText, boardText,
  boardHelpText, jobsListText, parseBoardFilter, effortLine,
} = await import('../web/builtin-commands.js')
const { projectSystemStatus } = await import('../web/routes/operator.js')
const { MODEL_TEXT, parseModelArgs, withRetry, windowWarning, EFFORT_LEVELS } = await import('../web/main-model.js')
const { SESSION_TEXT, humanBusy, contextClear } = await import('../web/session-control.js')
const { QUEUE_TEXT, formatBlocks, formatRunsList, formatRunDetail, formatOpenCalls } = await import('../web/queue-view.js')
const { OPTIONS_TEXT, discordOptionsText } = await import('../web/discord-options.js')
const { OWNER_TEXT, OWNER_UNSET_REPLY, ownerUnsetReply, ownerUnsetNotice } = await import('../owner-identity.js')
const { DEFAULT_GATE_CONFIG } = await import('../context-restart-gate.js')
const { GROMZO_TEXT } = await import('../web/gromzo-commands.js')
const { initDatabase } = await import('../db.js')

// Letters German never uses (á é í ó ő ú ű), and the commonest short Hungarian words of these texts.
const HUNGARIAN = /[áéíóőúűÁÉÍÓŐÚŰ]|\b(nincs|vagy|és|lásd|parancs\w*|kártya\w*|feladat\w*|futtat\w*|hiba|kész|még|nem|egy|az)\b/

type Entry = { where: string; lang: 'hu' | 'en' | 'de'; text: string }

/** Every text of a table in one language, a function called with placeholder arguments (truthy, then falsy). */
function render(v: unknown): string[] {
  if (typeof v === 'string') return [v]
  if (Array.isArray(v)) return [v.map(String).join('\n')]
  if (typeof v === 'function') {
    const n = v.length
    const a = (v as (...x: unknown[]) => unknown)(...Array.from({ length: n }, (_, i) => `X${i + 1}`))
    const b = (v as (...x: unknown[]) => unknown)(...Array.from({ length: n }, () => 0))
    return [...render(a), ...render(b)]
  }
  return []
}

function tableEntries(name: string, table: Record<string, unknown>): Entry[] {
  const out: Entry[] = []
  for (const [key, t] of Object.entries(table)) {
    for (const lang of ['hu', 'en', 'de'] as const) {
      expect(Object.hasOwn(t as object, lang), `${name}.${key} has ${lang}`).toBe(true)
      for (const text of render((t as Record<string, unknown>)[lang])) out.push({ where: `${name}.${key}`, lang, text })
    }
  }
  return out
}

const TABLES: Array<[string, Record<string, unknown>]> = [
  ['commands', CMD_TEXT], ['topic', TOPIC_TEXT], ['telegram', TG_TEXT], ['pending', PENDING_TEXT], ['custom', CC_TEXT],
  ['status', STATUS_TEXT], ['notMeasurable', { x: NOT_MEASURABLE }], ['builtin', BUILTIN_TEXT], ['registry', BUILTIN_REGISTRY_TEXT],
  ['model', MODEL_TEXT], ['session', SESSION_TEXT], ['queue', QUEUE_TEXT], ['options', OPTIONS_TEXT], ['owner', OWNER_TEXT],
  ['gromzo', GROMZO_TEXT], ['gromzoState', GROMZO_STATE_TEXT],
]

function allEntries(): Entry[] {
  const out = TABLES.flatMap(([n, t]) => tableEntries(n, t))
  for (const [hu, t] of Object.entries(STATUS_LABEL)) {
    out.push({ where: `label.${hu}`, lang: 'de', text: t.de }, { where: `label.${hu}`, lang: 'en', text: t.en })
  }
  for (const p of ALL_PLUGIN_PATCHES) {
    const t = PATCH_TEXT[p.name]
    expect(t, `patch ${p.name} has en and de`).toBeDefined()
    out.push({ where: `patch.${p.name}`, lang: 'de', text: t!.de.join(' ') }, { where: `patch.${p.name}`, lang: 'en', text: t!.en.join(' ') })
  }
  for (const lang of ['de', 'en'] as const) out.push({ where: 'boardHelp', lang, text: boardHelpLines(lang, 'marveen', 'Marveen').join('\n') })
  return out
}

beforeEach(() => { env.lang = undefined })
afterEach(() => { clearCommandsForTest() })

describe('the language of the command texts', () => {
  it('de only for AGENT_TEXT_LANG exactly de; unset, hu, en or anything else stays hu', () => {
    expect(commandLang()).toBe('hu')
    for (const v of ['hu', 'en', 'DE', 'german', '']) {
      env.lang = v
      expect(commandLang(), v).toBe('hu')
    }
    env.lang = 'de'
    expect(commandLang()).toBe('de')
  })

  it('every table entry has hu, en and de, and no German or English entry carries Hungarian', () => {
    const entries = allEntries()
    expect(entries.filter(e => e.lang === 'de').length).toBeGreaterThan(300)
    const bad = entries.filter(e => e.lang !== 'hu' && HUNGARIAN.test(e.text)).map(e => `${e.where} [${e.lang}]: ${e.text}`)
    expect(bad).toEqual([])
  })

  it('no em dash in any language', () => {
    expect(allEntries().filter(e => e.text.includes('—')).map(e => e.where)).toEqual([])
  })

  it('the status labels map back to the Hungarian key the operator page reads', () => {
    for (const hu of Object.keys(STATUS_LABEL)) {
      expect(huStatusLabel(statusLabel(hu, 'de'))).toBe(hu)
      expect(huStatusLabel(statusLabel(hu, 'en'))).toBe(hu)
      expect(statusLabel(hu, 'hu')).toBe(hu)
    }
  })
})

describe('AGENT_TEXT_LANG=de: the replies the owner sees', () => {
  beforeEach(() => { env.lang = 'de' })

  it('/help, an unknown command and a planned one are German', async () => {
    registerBuiltinCommands()
    const help = renderHelp()
    expect(help).toContain('Ein ? hinter einem Befehl')
    expect(help).toContain('ÄNDERT ETWAS, ohne Rückfrage')
    expect(help).toContain('/model [<Auswahl>] [<')
    expect(help.split('\n').filter(l => HUNGARIAN.test(l))).toEqual([])
    const replies: string[] = []
    const ctx = { reply: async (t: string) => { replies.push(t) }, ownerId: 1, now: Date.now() }
    await dispatchCommand('/gibtesnicht', ctx)
    await dispatchCommand('/runs stop abc', ctx)
    expect(replies[0]).toBe('Unbekannter Befehl: /gibtesnicht. Es wurde nichts ausgeführt. Siehe /help.')
    expect(replies[1]).toContain('Geplant, noch nicht verfügbar: /runs stop <nonce>')
    for (const r of replies) expect(r.match(HUNGARIAN)).toBeNull()
    for (const name of ['board', 'model', 'jobs', 'usage', 'stop', 'resume', 'approvals', 'runs', 'context', 'queue']) {
      expect(commandHelpText(name)?.match(HUNGARIAN) ?? null, name).toBeNull()
    }
  })

  it('/board, /model, /topic and the custom commands are German', async () => {
    expect(boardHelpText('marveen').match(HUNGARIAN)).toBeNull()
    expect(boardText([]).match(HUNGARIAN)).toBeNull()
    expect(parseBoardFilter(['w', 'p'])).toBe('Du hast zweimal eine Spalte angegeben: „p“.')
    const input = {
      measured: { model: 'claude-opus-5', atMs: Date.now() - 60_000 }, lastSent: null,
      hold: { model: 'claude-sonnet-5', until: Date.now() + 1800_000, revert_to: 'claude-opus-5' } as never,
      configured: 'claude-opus-5', effortConfigured: 'high', effortSent: null,
      choices: [{ name: 'opus', id: 'claude-opus-5' }, { name: 'sonnet', id: 'claude-sonnet-5' }], now: Date.now(),
    }
    expect(modelSummary(input).match(HUNGARIAN)).toBeNull()
    expect(modelHelpText(input).match(HUNGARIAN)).toBeNull()
    expect(effortLine(null, null)).toBe('Effort: nicht eingestellt (Standard der CLI) · lässt sich nicht nachprüfen')
    expect(jobsListText([])).toBe('keine geplanten Aufgaben')
    expect(topicHelpText().match(HUNGARIAN)).toBeNull()
    expect(topicListText('1', '/nonexistent/topics.json')).toBe(TOPIC_TEXT.listEmpty.de)
    const v = validateDefinition({ name: 'x', kind: 'actions', body: [{ action: 'nope' }] }, new Set())
    expect(v).toEqual({ ok: false, reason: 'Schritt 1: unbekannte Aktion: nope' })
    expect(stepsText([{ action: 'model', value: 'opus' }])).toBe('Schritte (1):\n1. model opus')
    const deps = { model: async () => ({ ok: false, text: 'x' }) } as never
    const r = await runActions([{ action: 'model', value: 'opus' }], Date.now(), deps)
    expect(r.text).toBe('1. model opus: FEHLER, x\nBei Schritt 1 angehalten (0/1 erledigt).')
    expect(defaultCommands().map(d => d.description)).toEqual(['Alias für /context clear', 'Alias für /context clear'])
  })

  it('/status is German, and the operator page still gets the Hungarian titles and labels', async () => {
    initDatabase(':memory:')
    const now = Date.now()
    const de = await getSystemStatus({ noCache: true, specs: liveBlockSpecs(now, 'telegram', 'de') })
    const text = formatSystemStatus(de, {}, 'de')
    expect(text).toContain('ZEITPLÄNE (24 Std.)')
    expect(text.split('\n').filter(l => HUNGARIAN.test(l))).toEqual([])
    const hu = await getSystemStatus({ noCache: true, specs: liveBlockSpecs(now, 'telegram', 'hu') })
    const keys = (s: typeof de) => projectSystemStatus(s).map(b => [b.key, b.title, b.rows.map(r => `${r.key}:${r.label}`)])
    expect(keys(de)).toEqual(keys(hu))
  }, 20_000)

  it('/model writes, /context clear, /queue, /runs, /options and the owner notes are German', async () => {
    const list = { choices: [{ name: 'opus', id: 'claude-opus-5', defaultHoldMinutes: 120 }], fromFile: true }
    expect(parseModelArgs([], list)).toMatch(/^Verwendung: \/model \[<Auswahl>\]/)
    expect(parseModelArgs(['opus', 'opus'], list)).toBe('Du hast zweimal ein Modell angegeben: „opus“.')
    expect(parseModelArgs(['xyz'], list)).toBe(`„xyz“ verstehe ich nicht. Möglich sind: Modell opus · Effort ${EFFORT_LEVELS.join('|')} · Dauer 4h, 30m, keep.`)
    expect(withRetry('/model opus', { ok: false, text: 'Nicht umgestellt: Die Sitzung arbeitet gerade.', busy: true }, { ownerId: 1, now: Date.now() }, '/nonexistent/dir/pending.json'))
      .toMatch(/^Nicht umgestellt: Die Sitzung arbeitet gerade\. Ich versuche es am Ende der Runde/)
    expect(windowWarning('claude-x', 10_000_000)?.match(HUNGARIAN) ?? null).toBeNull()
    expect(humanBusy('turn-active (3s ago, need 20s)')).toBe('hat gerade erst eine Runde beendet')
    const gate = {
      nowMs: 0, contextTokens: 1000, paneState: 'busy', paneUsageLimited: false, hardGuardPhase: null, pendingOutboundCount: 0,
      hasStaleOutbound: false, hasChildProcesses: false, msSinceTranscriptWrite: 600_000, hasOpenQuestion: false, hasLiveTaskState: false,
    } as never
    const clearDeps = { gather: () => ({ cfg: { ...DEFAULT_GATE_CONFIG }, inputs: gate }), softClear: async () => {}, session: () => 's', contextTokens: () => null }
    expect((await contextClear(0, clearDeps)).text).toBe('Nicht geleert: Die Sitzung arbeitet gerade.')
    const now = Date.now()
    const runs = {
      main: { idle: false, prompt: 'hallo', promptAt: now - 120_000, toolCalls: 3, open: [{ id: 'a', name: 'Bash', preview: 'Bash: ls', at: now - 60_000, children: [] }], messageSent: false },
      tasks: [{ name: 'heartbeat', agent: 'marveen', ts: now - 300_000 }],
    }
    const runText = [formatRunsList(runs, now), formatRunDetail(runs, 1, now), formatRunDetail(runs, 2, now), formatRunDetail(runs, 9, now)].join('\n')
    expect(runText).toContain('Hauptsitzung: läuft, gestartet vor 2 Min. · 3 Aufrufe · 1 offen · noch keine Nachricht raus · „hallo“')
    expect(runText.match(HUNGARIAN)).toBeNull()
    expect(formatOpenCalls(Array.from({ length: 7 }, (_, i) => ({ id: `${i}`, name: 'Bash', preview: 'Bash', at: null, children: [] })), now).at(-1)).toBe('+2 weitere')
    expect(formatBlocks([{ title: 'OFFENE FRAGE', lines: [] }, { title: 'FREIGABEN', lines: [], error: 'db zu' }])).toBe('OFFENE FRAGE\nnichts\n\nFREIGABEN\nFehler (db zu)')
    const options = discordOptionsText({ readAccess: () => ({ state: 'ok', access: { groups: { '123456789012345678': {} } } }), setting: () => ({ value: '', source: 'default' }) })
    expect(options.split('\n')[0]).toBe('Discord-Schalter')
    expect(options.match(HUNGARIAN)).toBeNull()
    expect(ownerUnsetReply()).toBe('Dieser Befehl lässt sich gerade nicht ausführen. Der Inhaber kann das im Dashboard einrichten.')
    expect(ownerUnsetNotice({ chatId: null, source: null, ambiguous: true, reason: 'r' })).toMatch(/^Chat-Befehle sind aus:/)
  })

  it('the formatters and measures follow the language', () => {
    expect(formatDuration(7200, 'de')).toBe('vor 2 Std.')
    expect(formatSpan(600, 'de')).toBe('10 Min.')
    expect(notMeasurable('x', 'de')).toBe('nicht messbar (x)')
    expect(taskRunsMeasure([], 'de').text).toBe('keine Daten (leeres Zeitfenster)')
    expect(quotaMeasure({ status: 'missing', reason: 'no-file' } as never, 'de').fiveHour.text).toBe('nicht messbar (kein Kontingentstand gespeichert)')
  })
})

describe('without the key: Hungarian, as before', () => {
  it('the same replies stay Hungarian', async () => {
    registerBuiltinCommands()
    expect(renderHelp().split('\n')[0]).toBe('Minden parancs után ?: részletes súgó példákkal, pl. /board ?')
    const replies: string[] = []
    await dispatchCommand('/nincsilyen', { reply: async (t: string) => { replies.push(t) }, ownerId: 1, now: Date.now() })
    expect(replies).toEqual(['Ismeretlen parancs: /nincsilyen. Nem futtattam semmit. Lásd /help.'])
    expect(effortLine(null, null)).toBe('Effort: nincs beállítva (a CLI alapértéke) · visszamérni nem tudjuk')
    expect(jobsListText([])).toBe('nincs ütemezett feladat')
    expect(formatDuration(7200)).toBe('2 órája')
    expect(notMeasurable('x')).toBe('nem mérhető (x)')
    expect(defaultCommands()).toEqual(DEFAULT_COMMANDS)
    expect(DEFAULT_COMMANDS[0]!.description).toBe('a /context clear aliasa')
    expect(boardHelpText('marveen').split('\n')[0]).toBe('/board: a kanban tábla')
    expect(renderHelp()).toContain('/model default: azonnal vissza az alapmodellre (és az alap effortra)')
    expect(humanBusy('pane-busy')).toBe('épp dolgozik')
    expect(ownerUnsetReply()).toBe(OWNER_UNSET_REPLY)
    expect(formatBlocks([{ title: 'X', lines: [] }])).toBe('X\nnincs')
    expect(discordOptionsText({ readAccess: () => ({ state: 'missing' }), setting: () => null }).split('\n')[0]).toBe('Discord-kapcsolók')
    registerCommand({ name: 'sajat', kind: 'write', source: 'custom', description: 'd', run: () => {} })
    expect(commandHelpText('sajat')).toContain('Saját parancs; a definíciója a dashboardon szerkeszthető.')
  })
})
