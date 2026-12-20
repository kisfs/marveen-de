// LANGDE5B1220: the German twins of the generated CLAUDE.md sections (src/web/agent-scaffold-de.ts), chosen by
// AGENT_TEXT_LANG=de, pinned against the ENGLISH twins they were translated from.
//
// What this pins, for every builder and branch combination generated-sections-en.test.ts covers:
//  - the code is the same as in English: every fenced line and backtick span (after TRANSLATED_SPANS_DE), so a German
//    install runs exactly the recipes an English one does;
//  - the German prose has no Hungarian (outside the protocol tokens) and no English sentence (outside the headings the
//    code finds a section by, which stay English as in templates/de);
//  - a switch en -> de -> en replaces each managed block in place, and back is the English file byte for byte.
// The English twin's own staleness guard (HU_SOURCE_HASHES) covers a Hungarian change; when an English body changes,
// the German twin is brought along by hand (EN_SOURCE_HASH below goes red).
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, readdirSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const tmpRoot = mkdtempSync(join(tmpdir(), 'marveen-sections-de-test-'))
// readEnvFile (src/env.ts) takes its folder from this at import time.
process.env.CLAUDECLAW_ENV_DIR = tmpRoot

vi.mock('../config.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../config.js')>()
  return {
    ...real,
    STORE_DIR: '/nonexistent/claudeclaw-test-store',
    PROJECT_ROOT: tmpRoot,
    OWNER_NAME: 'TestOwner',
    MAIN_AGENT_ID: 'agent-a',
    HEARTBEAT_AGENT_ID: 'heartbeat',
    BOT_NAME: 'Botty',
    CHANNEL_PROVIDER: 'telegram',
    WEB_PORT: 3420,
    OWNER_DRIVE_FOLDER: '',
    DASHBOARD_PUBLIC_URL: '',
    AGENT_API_ORIGIN: '',
    APP_TZ: 'Europe/Budapest',
    mainAgentRecipientLedgerEnabled: () => false,
  }
})
vi.mock('../settings-store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../settings-store.js')>()
  return { ...real, getEffectiveSettingValue: (key: string) => (key === 'AGENT_TOKENS' ? '1' : real.getEffectiveSettingValue(key)) }
})
vi.mock('../web/agent-config.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../web/agent-config.js')>()
  return {
    ...real,
    agentDir: (name: string) => join(tmpRoot, 'agents', name),
    agentConfigRoot: () => join(tmpRoot, 'agents'),
    listAgentNames: () => ['own-token-sub', 'shared-token-sub', 'curl-sub'],
    readAgentCapabilities: () => [],
  }
})
// The roster's role tags: own-token-sub reports to shared-token-sub, which may delegate to the main agent.
vi.mock('../web/agent-team.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../web/agent-team.js')>()
  return {
    ...real,
    readAgentTeam: (name: string) => ({
      role: 'member' as const,
      reportsTo: name === 'own-token-sub' ? 'shared-token-sub' : null,
      delegatesTo: name === 'shared-token-sub' ? ['agent-a'] : [],
      autoDelegation: false,
      trustFrom: [],
    }),
    resolveAgentSecurityProfile: (name: string) => (name === 'strict-sub' ? 'developer-junior' : 'default'),
  }
})
// The generators' prompts are captured, not sent.
const captured = { prompt: '' }
vi.mock('../agent.js', () => ({
  runAgent: async (prompt: string) => { captured.prompt = prompt; return { text: '# Generated\n' } },
}))
vi.mock('../web/atomic-write.js', () => ({
  atomicWriteFileSync: (path: string, content: string) => writeFileSync(path, content, 'utf-8'),
}))

// The profiles load from <PROJECT_ROOT>/templates/profiles (the mocked root): the real files, copied in.
mkdirSync(join(tmpRoot, 'templates', 'profiles'), { recursive: true })
for (const f of readdirSync(join(__dirname, '..', '..', 'templates', 'profiles'))) {
  copyFileSync(join(__dirname, '..', '..', 'templates', 'profiles', f), join(tmpRoot, 'templates', 'profiles', f))
}

const sc = await import('../web/agent-scaffold.js')
const en = await import('../web/agent-scaffold-en.js')
const de = await import('../web/agent-scaffold-de.js')

const MAIN = 'agent-a'
const OWN = 'own-token-sub'
const SHARED = 'shared-token-sub'
const CURL = 'curl-sub'
const STRICT = 'strict-sub'
for (const n of [OWN, SHARED, CURL, STRICT]) mkdirSync(join(tmpRoot, 'agents', n, '.claude'), { recursive: true })
writeFileSync(join(tmpRoot, 'agents', OWN, '.dashboard-token'), 'c'.repeat(64), { mode: 0o600 })
writeFileSync(join(tmpRoot, 'agents', CURL, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(bash:*)'] } }), 'utf-8')

function setLang(lang: 'hu' | 'en' | 'de' | null): void {
  if (lang === null) rmSync(join(tmpRoot, '.env'), { force: true })
  else writeFileSync(join(tmpRoot, '.env'), `AGENT_TEXT_LANG=${lang}\n`, 'utf-8')
}

/** Every builder with every branch combination it has (name picks main / own token / shared token). */
const NAMES = [MAIN, OWN, SHARED]
const B = [false, true]
const CASES: Array<{ id: string; build: () => string }> = [
  { id: 'mcp-list-channel', build: () => sc.buildMcpListChannelBody() },
  { id: 'mcp-list-channel-short', build: () => sc.buildMcpListChannelShortBody() },
  { id: 'background-checkpoint', build: () => sc.buildBackgroundCheckpointBody() },
  { id: 'pane-at-escape', build: () => sc.buildPaneAtEscapeBody() },
  { id: 'fleet-auth', build: () => sc.buildFleetAuthBody() },
  ...[OWN, SHARED].map((n) => ({ id: `fleet-roster:${n}`, build: () => sc.buildFleetRosterBody(n) })),
  ...NAMES.flatMap((n) => B.flatMap((h) => B.map((s) => ({ id: `autonomy:${n}:helper=${h}:strict=${s}`, build: () => sc.buildAutonomyBody(n, h, s) })))),
  ...B.flatMap((m) => B.map((l) => ({ id: `evidence:main=${m}:ledger=${l}`, build: () => sc.buildEvidenceBody(m, l) }))),
  ...NAMES.flatMap((n) => B.map((h) => ({ id: `message-close:${n}:helper=${h}`, build: () => sc.buildMessageCloseBody(h, n) }))),
  ...[MAIN, OWN].map((n) => ({ id: `skills-path-trap:${n}`, build: () => sc.buildSkillsPathTrapBody(n) })),
  ...NAMES.flatMap((n) => B.map((h) => ({ id: `system-directive-auth:${n}:helper=${h}`, build: () => sc.buildSystemDirectiveAuthBody(n, h) }))),
  ...NAMES.flatMap((n) => B.map((h) => ({ id: `agent-id-header:${n}:helper=${h}`, build: () => sc.buildAgentIdHeaderBody(n, h) }))),
  ...NAMES.flatMap((n) => B.map((h) => ({ id: `memory-search-label:${n}:helper=${h}`, build: () => sc.buildMemorySearchLabelBody(n, h) }))),
  ...NAMES.map((n) => ({ id: `strict-api:${n}`, build: () => sc.buildStrictApiBody(n) })),
  ...NAMES.map((n) => ({ id: `api-helper:${n}`, build: () => sc.buildApiHelperBody(n) })),
  { id: 'skill-section:curl', build: () => sc.buildSkillSection(undefined, join(tmpRoot, 'store', '.dashboard-token')) },
  { id: 'skill-section:helper', build: () => sc.buildSkillSection(OWN, join(tmpRoot, 'agents', OWN, '.dashboard-token')) },
]


/** Placeholders and example values translated on purpose (en -> de), as in the English twin's TRANSLATED_SPANS. */
const TRANSLATED_SPANS_DE: Array<[en: string, de: string]> = [
  ['[NOTICE] CATEGORY_KEY: WHAT I wanted to do, but level 1 means I only flag it.', '[HINWEIS] CATEGORY_KEY: WAS ich tun wollte, aber wegen Stufe 1 nur melde.'],
  ['What you plan to do and why', 'Was du vorhast und warum'],
  ['<address>', '<adresse>'],
  ['<where from>', '<woher>'],
  ['<old-id>', '<alte-id>'],
  ['[YYYY-MM-DD: OUTDATED, because ... (new memory #id)]', '[JJJJ-MM-TT: VERALTET, weil ... (neue Erinnerung #id)]'],
  ['<project-root>', '<projekt-root>'],
  ['<your-own-name>', '<dein-eigener-name>'],
  ['<your-name>', '<dein-name>'],
  ['date=<from>..<to>', 'date=<von>..<bis>'],
  ['KEYWORD', 'KULCSSZO'],
  ['"content":"WHAT"', '"content":"WAS"'],
  ['## HH:MM -- Topic', '## HH:MM -- Thema'],
  ['What happened, what the result was', 'Was passiert ist, was das Ergebnis war'],
  ['[the message in short]', '[die Nachricht in Kürze]'],
  ['"why it is needed, what it fixes"', '"warum er nötig ist, was er behebt"'],
]
const translate = (span: string) => TRANSLATED_SPANS_DE.reduce((s, [e, d]) => s.split(e).join(d), span)

const CODE_LINE = /^(bash |curl |node |grep |mkdir |python3 |cat |SKILLEOF$|JSON$|\{"from"|  -H |  --data-binary )/

function codeSpans(text: string): string[] {
  const out: string[] = []
  let inFence = false
  for (const line of text.split('\n')) {
    if (line.trimStart().startsWith('```')) { inFence = !inFence; out.push(line.trim()); continue }
    if (inFence) { out.push(line); continue }
    for (const m of line.matchAll(/`([^`]+)`/g)) out.push(m[1])
    if (CODE_LINE.test(line)) out.push(line)
  }
  return out.sort()
}

function prose(text: string): string {
  let inFence = false
  return text.split('\n').filter((line) => {
    if (line.trimStart().startsWith('```')) { inFence = !inFence; return false }
    return !inFence && !CODE_LINE.test(line)
  }).map((l) => l.replace(/`[^`]+`/g, ' ')).join('\n')
}

const proseIds = (text: string): string[] => [
  ...(text.match(/"[a-z_]+":"[^"]*"/g) ?? []),
  ...(text.match(/\b[a-z_]+="[^"]*"/g) ?? []),
  ...(text.match(new RegExp(`${tmpRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\s\`'")]*`, 'g')) ?? []),
].map((id) => id.replace(/[.,;:]$/, '')).sort() // a German sentence may end right after a path the English one continues

const PROTOCOL = ['Ismeretlen sender [ID] jelezett első üzenettel', 'Ki ez, mit válaszoljak?', '[Napló ',
  // The headings the code finds a section by stay English (templates/de refers to them by these names).
  'Self-learning and the Skill system', 'Time handling', 'Skill path trap']
const stripProtocol = (t: string) => PROTOCOL.reduce((x, tok) => x.split(tok).join(' '), t)
// Hungarian-only accents (German shares ö and ü).
const HU_ACCENT = /[áéíóőúűÁÉÍÓŐÚŰ]/
const HU_WORDS = /\b(hogy|vagy|csak|kell|mert|nincs|soha|akkor|amit|majd|neked|tehat|ezert|ugyanaz|mielott|eloszor)\b/i
// Common English words that only an untranslated sentence would carry.
const EN_WORDS = /\b(the|and|you|your|with|must|never|when|this|that|before|after|only|which|from|into)\b/

function germanProse(text: string): { hu: string[]; en: string[] } {
  // Identifiers inside a sentence (from="system", "agent_id":"x") are code, not English prose.
  const p = stripProtocol(prose(text)).replace(/"[a-z_]+":"[^"]*"/g, ' ').replace(/\b[a-z_]+="[^"]*"/g, ' ')
  return {
    hu: p.split('\n').filter((l) => HU_ACCENT.test(l) || HU_WORDS.test(l)),
    en: p.split('\n').filter((l) => EN_WORDS.test(l)),
  }
}

describe('generated sections: the German twin of every English body', () => {
  it('only the exact key de picks German; without the key Hungarian, with en English', () => {
    setLang(null)
    expect(sc.buildFleetAuthBody()).toContain('## Flotta-szintű AUTH-szabály')
    setLang('en')
    expect(sc.buildFleetAuthBody()).toContain('## Fleet-wide AUTH rule')
    setLang('de')
    expect(sc.buildFleetAuthBody()).toContain('## Flottenweite AUTH-Regel')
  })

  for (const c of CASES) {
    it(`${c.id}: the same code as in English, and German prose`, () => {
      setLang('en')
      const enBody = c.build()
      setLang('de')
      const deBody = c.build()
      expect(deBody).not.toBe(enBody)
      expect(codeSpans(deBody)).toEqual(codeSpans(enBody).map(translate).sort())
      expect(proseIds(deBody)).toEqual(proseIds(enBody).map(translate).sort())
      expect(germanProse(deBody)).toEqual({ hu: [], en: [] })
      expect(deBody.split('\n')[0].startsWith('## ')).toBe(true)
    })
  }

  it('the roster role tags and hierarchy lines are German', () => {
    setLang('de')
    const own = sc.buildFleetRosterBody(OWN)
    const shared = sc.buildFleetRosterBody(SHARED)
    expect(own).toContain(`- **${SHARED}** (agent_id: ${SHARED}) (deine Teamleitung): -`)
    expect(own).toContain(`Deine Teamleitung: **${SHARED}**.`)
    expect(shared).toContain(`- **${OWN}** (agent_id: ${OWN}) (berichtet an dich): -`)
    expect(shared).toContain(`An dich berichten: **${OWN}**.`)
  })

  it('the skills heading is the one the German template points at ("Skill path trap")', () => {
    const tpl = readFileSync(join(__dirname, '..', '..', 'templates', 'de', 'CLAUDE.md.template'), 'utf-8')
    expect(tpl).toContain('Skill path trap')
    expect(de.SKILLS_TRAP_HEADING_DE.startsWith('## Skill path trap')).toBe(true)
    expect(de.SKILL_SECTION_HEADING_DE).toBe(en.SKILL_SECTION_HEADING_EN)
  })

  it('a switch en -> de -> en replaces each managed block in place; back is the English file byte for byte', () => {
    const file = join(tmpRoot, 'CLAUDE.md')
    writeFileSync(file, '# Main\n\nOwner text.\n', 'utf-8')
    const ensures = [sc.ensureAutonomySection, sc.ensureSkillsPathTrapSection, sc.ensureSystemDirectiveAuthSection,
      sc.ensureAgentIdHeaderSection, sc.ensureMemorySearchLabelSection, sc.ensureFleetAuthSection, sc.ensureEvidenceSection,
      sc.ensureMcpListChannelSection, sc.ensureMessageCloseSection, sc.ensureApiHelperSection, sc.ensureBackgroundCheckpointSection,
      sc.ensurePaneAtEscapeSection]
    setLang('en')
    for (const e of ensures) e(MAIN)
    const enText = readFileSync(file, 'utf-8')
    setLang('de')
    for (const e of ensures) e(MAIN)
    const deText = readFileSync(file, 'utf-8')
    const begins = (t: string) => (t.match(/<!-- BEGIN GENERATED: /g) ?? []).length
    expect(begins(deText)).toBe(12)
    expect(deText.startsWith('# Main\n\nOwner text.\n')).toBe(true)
    expect(deText).toContain('## Fakten und Vermutungen')
    expect(deText).not.toContain('## Facts and guesses')
    for (const e of ensures) e(MAIN)
    expect(readFileSync(file, 'utf-8')).toBe(deText)
    setLang('en')
    for (const e of ensures) e(MAIN)
    expect(readFileSync(file, 'utf-8')).toBe(enText)
  })

  it('the compact short rules: the same code as in English, German prose', () => {
    const F = sc.scaffoldFrags(OWN)
    const ids = ['autonomy-wiring', 'skills-path-trap', 'fleet-auth', 'mcp-list-channel', 'message-close', 'agent-id-header',
      'background-checkpoint', 'pane-at-escape', 'memory-fact-change', 'api-helper']
    const COMPACT_SPANS: Array<[string, string]> = [
      ['"<keywords>" <file>', '"<stichwörter>" <datei>'], ['<recipient> <file>', '<empfänger> <datei>'], [`daily-log ${OWN} <file>`, `daily-log ${OWN} <datei>`],
    ]
    for (const id of ids) {
      for (const isMain of B) {
        const e = en.compactLinesEn(id, OWN, isMain, F).join('\n')
        const d = de.compactLinesDe(id, OWN, isMain, F).join('\n')
        expect(codeSpans(d), id).toEqual(codeSpans(e).map(translate).map((s) => COMPACT_SPANS.reduce((x, [a, b]) => x.split(a).join(b), s)).sort())
        expect(germanProse(d), id).toEqual({ hu: [], en: [] })
      }
    }
  })
})

async function claudeMdPrompt(name: string): Promise<string> {
  captured.prompt = ''
  const out = await sc.generateClaudeMd(name, 'Test agent', 'test-model')
  return `${captured.prompt}\n=== appended ===\n${out}`
}

describe('the new sub-agent\'s CLAUDE.md, SOUL and SKILL prompts in German', () => {
  for (const n of [OWN, SHARED, CURL, STRICT]) {
    it(`${n}: the same recipes as in English, German instructions, German appended blocks`, async () => {
      setLang('en')
      const enP = await claudeMdPrompt(n)
      setLang('de')
      const deP = await claudeMdPrompt(n)
      expect(codeSpans(deP)).toEqual(codeSpans(enP).map(translate).sort())
      expect(proseIds(deP)).toEqual(proseIds(enP).map(translate).sort())
      expect(deP).toContain('Schreib die CLAUDE.md auf Deutsch.')
      expect(deP).toContain(de.SKILL_SECTION_HEADING_DE)
      expect(deP).toContain('## Die anderen Agenten der Flotte')
      expect(deP).toContain('## Autonomie und Freigabe')
      expect(deP).toContain('Ismeretlen sender [ID] jelezett első üzenettel:')
      expect(deP).not.toContain('Write the CLAUDE.md in English')
    })
  }

  it('SOUL.md and SKILL.md prompts: German on de', async () => {
    setLang('de')
    await sc.generateSoulMd(OWN, 'x')
    expect(captured.prompt).toContain('Schreib die SOUL.md auf Deutsch.')
    await sc.generateSkillMd('demo', 'x')
    expect(captured.prompt).toContain('Schreib die SKILL.md auf Deutsch.')
  })

  it('the fleet base rules: the same code as in English, German prose', () => {
    for (const helper of B) {
      const base = { agentName: OWN, helper, tokenPath: join(tmpRoot, 'store', '.dashboard-token'), driveFolder: '' }
      const e = sc.fleetBaseRulesTemplate({ ...base, lang: 'en' })
      const d = sc.fleetBaseRulesTemplate({ ...base, lang: 'de' })
      expect(codeSpans(d)).toEqual(codeSpans(e).map(translate).sort())
      expect(germanProse(d).hu).toEqual([])
    }
  })
})

describe('the skill and time sections on a German install: the English heading, a German body', () => {
  it('an unedited English skill section (written before LANGDE5B) becomes German; ensure again changes nothing', () => {
    const file = join(tmpRoot, 'agents', SHARED, 'CLAUDE.md')
    setLang('en')
    const enForm = sc.buildSkillSection(SHARED, join(tmpRoot, 'store', '.dashboard-token'))
    writeFileSync(file, `# Sub\n\n${enForm}\n\n## After\n\nkept\n`, 'utf-8')
    setLang('de')
    expect(sc.ensureSkillSectionCurrent(SHARED)).toBe(true)
    const up = readFileSync(file, 'utf-8')
    expect(up).toContain(de.SKILL_SECTION_HEADING_DE)
    expect(up).not.toContain('You are a self-improving agent.')
    expect(up).toContain('## After\n\nkept\n')
    expect(sc.ensureSkillSectionCurrent(SHARED)).toBe(false)
  })

  it('a hand-edited English skill section stays as it is', () => {
    const file = join(tmpRoot, 'agents', SHARED, 'CLAUDE.md')
    setLang('en')
    const edited = sc.buildSkillSection(SHARED, join(tmpRoot, 'store', '.dashboard-token')) + '\n- My own line.'
    writeFileSync(file, `# Sub\n\n${edited}\n`, 'utf-8')
    setLang('de')
    expect(sc.ensureSkillSectionCurrent(SHARED)).toBe(false)
  })

  it('the time section: the English heading above the marker, German body; an English stock section is upgraded', () => {
    setLang('de')
    const block = sc.timeHandlingBlock('Europe/Budapest', 'Europe/Budapest')
    expect(block.startsWith('## Time handling\n')).toBe(true)
    expect(germanProse(block).hu).toEqual([])
    const enSection = en.timeHandlingSectionEn('Europe/Budapest', 'UTC')
    const up = sc.upgradeTimeHandlingSection(`# Sub\n\n${enSection}\n`, 'Europe/Budapest', 'UTC')
    expect(up).not.toBeNull()
    expect(up).toContain(sc.timeHandlingBlock('Europe/Budapest', 'UTC'))
  })
})

const REPO_TEMPLATE = join(__dirname, '..', '..', 'templates', 'settings.json.template')
type Hook = { type?: string; prompt?: string }
const preCompactPrompt = (json: string): string => {
  const t = JSON.parse(json) as { hooks: Record<string, Array<{ hooks: Hook[] }>> }
  return t.hooks.PreCompact.flatMap((g) => g.hooks).find((h) => h.type === 'agent')!.prompt!
}
const PRECOMPACT_TRANSLATED_DE: Array<[string, string]> = [
  ['one sentence on what you are doing', 'ein Satz, was du gerade tust'],
  ['a step already done', 'ein bereits erledigter Schritt'],
  ['what you already handed to whom', 'was du schon wem übergeben hast'],
  ['the next concrete step', 'der nächste konkrete Schritt'],
  ['an open decision or blocker, if any', 'eine offene Entscheidung oder ein Blocker, falls vorhanden'],
]
const commandLines = (prompt: string, map: Array<[string, string]> = []) => prompt.split('\n')
  .filter((l) => /^\s*(bash |mkdir |\{"summary"|SKILLEOF$)/.test(l) || /scripts\/skill-index\.sh/.test(l))
  .map((l) => l.replace(/^.*?(bash \{\{PROJECT_ROOT\}\}\/scripts\/skill-index\.sh)/, '$1'))
  .map((l) => map.reduce((x, [a, b]) => x.split(a).join(b), l))

describe('the PreCompact agent-hook prompt on a German install', () => {
  const raw = readFileSync(REPO_TEMPLATE, 'utf-8')

  it('with de only the PreCompact agent prompt changes, its commands are the English ones', () => {
    setLang('de')
    const out = sc.localizeSettingsTemplate(raw)
    const dePrompt = preCompactPrompt(out)
    expect(dePrompt).toBe(de.PRECOMPACT_PROMPT_DE_TPL)
    const strip = (j: string) => JSON.stringify(JSON.parse(j, (k, v) => (k === 'prompt' ? '<p>' : v)))
    expect(strip(out)).toBe(strip(raw))
    expect(commandLines(dePrompt)).toEqual(commandLines(en.PRECOMPACT_PROMPT_EN_TPL, PRECOMPACT_TRANSLATED_DE))
    expect(commandLines(dePrompt).length).toBeGreaterThanOrEqual(7)
    expect(stripProtocol(dePrompt).split('\n').filter((l) => HU_ACCENT.test(l))).toEqual([])
  })

  it('retiredHookPromptsFor: "de:" keys only for de, nothing crosses', () => {
    const all = { PreCompact: ['hu-old'], 'en:PreCompact': ['en-old'], 'de:PreCompact': ['de-old'] }
    expect(sc.retiredHookPromptsFor(all, 'de')).toEqual({ PreCompact: ['de-old'] })
    expect(sc.retiredHookPromptsFor(all, 'en')).toEqual({ PreCompact: ['en-old'] })
    expect(sc.retiredHookPromptsFor(all, 'hu')).toEqual({ PreCompact: ['hu-old'] })
  })
})

describe('staleness guard: an English body change needs its German twin', () => {
  it('the English bodies are the ones the German twin was written against', () => {
    setLang('en')
    const h = createHash('sha256')
    for (const c of CASES) h.update(`${c.id}\n${c.build().split(tmpRoot).join('<ROOT>')}\n`)
    h.update(en.PRECOMPACT_PROMPT_EN_TPL)
    const digest = h.digest('hex').slice(0, 16)
    expect(EN_SOURCE_HASH, `an English body changed; update its German twin in agent-scaffold-de.ts, then set EN_SOURCE_HASH to '${digest}'`).toBe(digest)
  })
})

const EN_SOURCE_HASH = '064ce5759fb85bd6'
