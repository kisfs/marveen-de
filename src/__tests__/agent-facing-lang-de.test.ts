// LANGDE5A1220: the agent-facing runtime texts of the German edition. de comes only from AGENT_TEXT_LANG=de (a German
// DASHBOARD_LANG without the key stays English, as before); hu and en are unchanged. The bracketed prefixes and the
// literal markers (TASK-FOLYTATAS, KOTEG, Uzenet, the federation block comments) stay as they are in every language.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const settings = vi.hoisted(() => ({ dashboardLang: undefined as unknown, agentTextLang: undefined as string | undefined }))
vi.mock('../settings-store.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getEffectiveSettingValue: (key: string) => (key === 'DASHBOARD_LANG' ? settings.dashboardLang : undefined),
}))
vi.mock('../env.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../env.js')>()
  return {
    ...real,
    readEnvFile: (keys?: string[]) => (keys?.includes('AGENT_TEXT_LANG')
      ? (settings.agentTextLang ? { AGENT_TEXT_LANG: settings.agentTextLang } : {})
      : real.readEnvFile(keys)),
  }
})

const { agentFacingLangDe } = await import('../web/agent-text-lang.js')
const { restartWakePrompt, mainRestartWakePrompt, wakeTextLang } = await import('../web/restart-wake.js')
const { gateWakePrompt, gateAlertText, gateWorkChildLabel } = await import('../web/context-restart-gate-runner.js')
const { systemDirectiveEnvelope } = await import('../web/system-directive.js')
const { nudgeText, NUDGE_MAX_CHARS } = await import('../web/inbox-nudge-watcher.js')
const { kanbanCreateWarningText } = await import('../web/routes/kanban.js')
const { renderFederationBlock, renderSubAgentFederationBlock, renderPolicySeed, renderRoutingDirective, FEDERATION_BLOCK_BEGIN, FEDERATION_BLOCK_END, FEDERATION_POLICY_ANCHOR } = await import('../web/federation/onboarding.js')
const { mainAgentCapabilitySummary, buildSummaryPrompt } = await import('../web/federation/capabilities.js')
const { MAIN_AGENT_ID } = await import('../config.js')

beforeEach(() => { settings.dashboardLang = undefined; settings.agentTextLang = undefined })

const handoff = { path: '/x/HANDOFF.md', mtimeMs: Date.UTC(2026, 10, 25, 9, 0), ageMs: 12 * 60_000 }
// Words of the Hungarian (accent-less) and English texts that no German text contains.
const NOT_GERMAN = /\b(munkamenet\w*|ujrainditott\w*|atado\w*|FOLYTASD|kartya\w*|The system|Your session|You started|verify before|If new inbound)\b/i
const EM_DASH = /—/

describe('agentFacingLangDe', () => {
  it('de only for the key exactly de; everything else as agentFacingLang', () => {
    expect(agentFacingLangDe(() => undefined)).toBe('hu')
    settings.dashboardLang = 'de'
    expect(agentFacingLangDe(() => settings.dashboardLang)).toBe('en')
    settings.agentTextLang = 'de'
    expect(agentFacingLangDe(() => settings.dashboardLang)).toBe('de')
    settings.agentTextLang = 'en'
    expect(agentFacingLangDe(() => 'hu')).toBe('en')
    settings.agentTextLang = 'hu'
    expect(agentFacingLangDe(() => 'en')).toBe('hu')
  })

  it('the wake texts follow it', () => {
    settings.agentTextLang = 'de'
    expect(wakeTextLang()).toBe('de')
    expect(restartWakePrompt('x')).toBe(restartWakePrompt('x', 'de'))
    settings.agentTextLang = undefined
    settings.dashboardLang = 'de'
    expect(wakeTextLang()).toBe('en')
  })
})

describe('the German wake texts', () => {
  it('prefixes unchanged, German sentences, no em dash', () => {
    const w = restartWakePrompt('api-restart', 'de')
    const mainH = mainRestartWakePrompt('manual-main-restart', handoff, 'de')
    const mainN = mainRestartWakePrompt('manual-main-restart', null, 'de')
    const gateMain = gateWakePrompt(MAIN_AGENT_ID, 'de')
    const gateSub = gateWakePrompt('some-sub-agent', 'de')
    for (const t of [w, mainH, mainN, gateMain, gateSub]) {
      expect(t, t).not.toMatch(NOT_GERMAN)
      expect(t, t).not.toMatch(EM_DASH)
    }
    expect(w.startsWith('[RESTART-WAKE] Das System hat deine Sitzung neu gestartet (--continue, Grund: api-restart)')).toBe(true)
    expect(mainH.startsWith('[RESTART-WAKE] Deine Sitzung wurde von Hand neu gestartet')).toBe(true)
    expect(mainH).toContain('/x/HANDOFF.md ist aktuell (geschrieben: 2026-11-25T09:00Z, vor 12 Minuten)')
    expect(mainH.endsWith('Schick wegen des Neustarts KEINE Nachricht in deinen Kanal.')).toBe(true)
    expect(mainN).not.toContain('HANDOFF')
    expect(mainRestartWakePrompt('r', { ...handoff, ageMs: 60_000 }, 'de')).toContain('vor 1 Minute)')
    expect(mainRestartWakePrompt('r', { ...handoff, ageMs: 10_000 }, 'de')).toContain('vor weniger als einer Minute)')
    expect(gateMain.startsWith('[CONTEXT-RESTART-GATE] Du startest mit frischem Kontext')).toBe(true)
    expect(gateMain).toContain('TASK-FOLYTATAS')
    expect(gateMain).toContain('halte das im Transkript fest')
    expect(gateSub).toContain(`dem Hauptagenten (${MAIN_AGENT_ID})`)
  })

  it('the gate alert keeps its prefix and prints only the numbers', () => {
    const a = { name: 'samu', blockedSinceMin: 600, reason: 'live-child-processes', workChildren: [{ pid: 4321, ageSeconds: 130 }], thresholdTokens: 160_000, stuckLong: true }
    const t = gateAlertText(a, 'de')
    expect(t.startsWith('[CONTEXT-RESTART-GATE-RIASZTAS] Das Gate des Agenten „samu“ ist seit 600 Minuten')).toBe(true)
    expect(t).toContain('Blockierende Kindprozesse: PID 4321 (2 Min.)')
    expect(t).toContain('160k Token')
    expect(t).toContain('ACHTUNG:')
    expect(gateAlertText({ ...a, stuckLong: false }, 'de')).not.toContain('ACHTUNG')
    expect(gateWorkChildLabel({ pid: 1, ageSeconds: 60 }, 'de')).toBe('PID 1 (1 Min.)')
    expect(gateWorkChildLabel({ pid: 1, ageSeconds: 60 }, 'en')).toBe('PID 1 (1m)')
    expect(gateWorkChildLabel({ pid: 1, ageSeconds: 60 }, 'hu')).toBe('PID 1 (1p)')
  })
})

describe('the German directive envelope', () => {
  it('the header prefix as the rules match it, one closing bracket only, the German section name', () => {
    const e = systemDirectiveEnvelope(42, 'de')
    expect(e.startsWith('[SYSTEM-DIREKTIVA msg_id:42 ')).toBe(true)
    expect(e.endsWith(']')).toBe(true)
    expect(e.indexOf(']')).toBe(e.length - 1)
    expect(e).toContain('GET /api/messages/42')
    expect(e).toContain('„Systemdirektiven prüfen“')
    expect(e).toContain('KOTEG')
    expect(e).toContain('Uzenet')
    expect(e).not.toMatch(EM_DASH)
  })
})

describe('the German inbox nudge', () => {
  it('one ASCII row, no slots, asks instead of asserting', () => {
    const t = nudgeText('de')
    expect(t.length).toBeLessThanOrEqual(NUDGE_MAX_CHARS)
    expect(t).toMatch(/^[\x20-\x7E]+$/)
    expect(t).not.toMatch(/[{}$]/)
    expect(t.startsWith('[Inbox] ')).toBe(true)
    expect(t).toContain('?')
  })
})

describe('the German kanban warning', () => {
  it('names what is missing, empty without warnings', () => {
    expect(kanbanCreateWarningText(['missing_project', 'missing_due_date'], 'de')).toContain('kein Projekt und kein Fälligkeitsdatum')
    expect(kanbanCreateWarningText(['missing_project'], 'de')).toContain('hat aber kein Projekt.')
    expect(kanbanCreateWarningText(['missing_due_date'], 'de')).toContain('hat aber kein Fälligkeitsdatum.')
    expect(kanbanCreateWarningText([], 'de')).toBe('')
  })
})

describe('the German federation texts', () => {
  const id = { botName: 'Bot', mainAgentId: 'main', webPort: 3420, lang: 'de' as const }
  const cfg = { enabled: true, systemId: 'a', peers: [{ id: 'b', baseUrl: 'https://b.example', outboundToken: '' }, { id: 'c', baseUrl: 'https://c.example', outboundToken: 't' }] } as never

  it('the main block: markers intact, German body, peers listed, no em dash', () => {
    const b = renderFederationBlock(cfg, id)
    expect(b.startsWith(`${FEDERATION_BLOCK_BEGIN}\n### Föderation: Partnersysteme\n`)).toBe(true)
    expect(b.endsWith(FEDERATION_BLOCK_END)).toBe(true)
    expect(b).toContain('- `b` (https://b.example): Kopplung noch nicht abgeschlossen, daher noch nicht adressierbar')
    expect(b).toContain('- `c` (https://c.example)\n')
    expect(b).toContain('bash scripts/marveen-api.sh message main <system>/<agent> nachricht.txt')
    expect(b).toContain('GET /api/federation/directory')
    expect(b).not.toMatch(EM_DASH)
    expect(renderFederationBlock({ ...(cfg as object), peers: [] } as never, id)).toContain('- (keine Partner eingerichtet)')
  })

  it('the sub-agent block and the policy seed', () => {
    const s = renderSubAgentFederationBlock(id)
    expect(s.startsWith(`${FEDERATION_BLOCK_BEGIN}\n### Föderation: Aufgabe aus einem Partnersystem\n`)).toBe(true)
    expect(s.endsWith(FEDERATION_BLOCK_END)).toBe(true)
    expect(s).toContain('<untrusted source="federation:<system>:<agent>">')
    expect(s).not.toMatch(EM_DASH)
    const p = renderPolicySeed('de')
    expect(p.startsWith(`${FEDERATION_POLICY_ANCHOR}\n### Föderationsrichtlinie`)).toBe(true)
    expect(p).not.toMatch(EM_DASH)
  })

  it('every routing mode has a German text that points to the catalog', () => {
    for (const mode of ['strong', 'advisory', 'catalog-first'] as const) {
      const r = renderRoutingDirective(mode, 'de')
      expect(r).toContain('GET /api/federation/directory')
      expect(r).toContain('delegierst du nie weiter')
      expect(r).not.toBe(renderRoutingDirective(mode, 'en'))
    }
  })

  it('the capability summary and the summary prompt', () => {
    expect(mainAgentCapabilitySummary('de')).toMatch(/^.+: der zentrale Koordinator des Systems/)
    const src = { displayName: 'X', model: 'm', roleHead: 'r', skills: [] }
    expect(buildSummaryPrompt('x', src, 'de')).toContain('Schreib auf Deutsch.')
    expect(buildSummaryPrompt('x', src, 'en')).toContain('Write in English.')
  })
})
