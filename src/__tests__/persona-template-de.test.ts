// LANGDE1209: the German persona templates (templates/de) are a translation of the English ones (templates/en). What
// code or an agent runs stays byte-identical: every fenced block, every inline code span, every placeholder; the
// heading structure is the same, and the three headings code matches literally stay English. The pick: a de install
// (AGENT_TEXT_LANG=de, read as en everywhere) renders the German file when there is one; nothing else changes.
import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(__dirname, '..', '..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')
const NAMES = ['CLAUDE.md.template', 'SOUL.md.template'] as const
// src/web/agent-text-lang.ts renderedEnglish + scripts/lib/persona-template.sh, federation/onboarding.ts
// INTERAGENT_HEADINGS, agent-scaffold-en.ts SKILL_SECTION_HEADING_EN, agent-scaffold.ts TIME_SECTION_HEADING_EN
const CODE_ANCHORS = ['## Inter-agent communication', '## Self-learning and the Skill system', '## Time handling']

function parts(text: string) {
  const fences: string[] = []
  const prose: string[] = []
  let inFence = false
  let cur: string[] = []
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) {
      if (inFence) { cur.push(line); fences.push(cur.join('\n')); cur = [] } else cur = [line]
      inFence = !inFence
      continue
    }
    if (inFence) cur.push(line)
    else prose.push(line)
  }
  const spans = prose.flatMap((l) => l.match(/`[^`]+`/g) ?? [])
  const headings = prose.filter((l) => /^#{1,6} /.test(l))
  const placeholders = (text.match(/\{\{[A-Z_]+\}\}/g) ?? []).sort()
  return { fences, spans, headings, placeholders }
}

describe('templates/de: a translation of templates/en, code untouched (LANGDE1209)', () => {
  for (const name of NAMES) {
    const en = parts(read(`templates/en/${name}`))
    const de = parts(read(`templates/de/${name}`))
    it(`${name}: fenced blocks, inline code spans and placeholders byte-identical`, () => {
      expect(de.fences).toEqual(en.fences)
      expect(de.spans).toEqual(en.spans)
      expect(de.placeholders).toEqual(en.placeholders)
    })
    it(`${name}: the same heading levels in the same order; the anchors code matches stay English`, () => {
      expect(de.headings.map((h) => h.split(' ')[0])).toEqual(en.headings.map((h) => h.split(' ')[0]))
      for (const a of CODE_ANCHORS) expect(de.headings.includes(a), a).toBe(en.headings.includes(a))
    })
    it(`${name}: no em or en dash, and it is German (not a copy)`, () => {
      const t = read(`templates/de/${name}`)
      expect(t).not.toMatch(/[–—]/)
      expect(t).not.toBe(read(`templates/en/${name}`))
      expect(t).toMatch(/\bdu\b|\bdeine?\b/)
    })
  }
})

describe('persona_template picks templates/de for a de install (LANGDE1209)', () => {
  let dir = ''
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = '' })
  function pick(name: string, o: { env?: string; lang?: string; de?: boolean }, mode = '') {
    dir = mkdtempSync(join(tmpdir(), 'persona-de-'))
    for (const sub of ['', 'en', ...(o.de === false ? [] : ['de'])]) {
      mkdirSync(join(dir, 'templates', sub), { recursive: true })
      for (const n of NAMES) writeFileSync(join(dir, 'templates', sub, n), sub || 'hu')
    }
    if (o.env !== undefined) writeFileSync(join(dir, '.env'), o.env)
    const env: Record<string, string> = { PATH: process.env.PATH ?? '' }
    if (o.lang !== undefined) env.MARVEEN_LANG = o.lang
    const r = spawnSync('bash', ['-c', `. "$1"; persona_template "$2" "$3" ${mode}`, '_', join(ROOT, 'scripts/lib/persona-template.sh'), dir, name], { env, encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(0)
    return r.stdout.split(dir).join('<dir>')
  }
  const envFile = () => readFileSync(join(dir, '.env'), 'utf8')

  it('first render with MARVEEN_LANG=de: the key de, the German file', () => {
    expect(pick('CLAUDE.md.template', { lang: 'de', env: '' }, 'decide')).toBe('<dir>/templates/de/CLAUDE.md.template')
    expect(envFile()).toBe('AGENT_TEXT_LANG=de\n')
  })
  it('a later render of a de install: the German file, nothing written', () => {
    expect(pick('SOUL.md.template', { env: 'AGENT_TEXT_LANG=de\n' })).toBe('<dir>/templates/de/SOUL.md.template')
    expect(envFile()).toBe('AGENT_TEXT_LANG=de\n')
  })
  it('no German file: English, as before', () => {
    expect(pick('CLAUDE.md.template', { env: 'AGENT_TEXT_LANG=de\n', de: false })).toBe('<dir>/templates/en/CLAUDE.md.template')
  })
  it('hu, en and another code are untouched by the German file', () => {
    expect(pick('CLAUDE.md.template', { env: 'AGENT_TEXT_LANG=en\n' })).toBe('<dir>/templates/en/CLAUDE.md.template')
    expect(pick('CLAUDE.md.template', { env: 'AGENT_TEXT_LANG=hu\n' })).toBe('<dir>/templates/CLAUDE.md.template')
    expect(pick('CLAUDE.md.template', { env: 'AGENT_TEXT_LANG=fr\n' })).toBe('<dir>/templates/en/CLAUDE.md.template')
    expect(pick('CLAUDE.md.template', { env: '' })).toBe('<dir>/templates/CLAUDE.md.template')
  })
  it('the key as the readers serve it is still en for de (seeds, update.sh, the hooks)', () => {
    dir = mkdtempSync(join(tmpdir(), 'persona-de-'))
    writeFileSync(join(dir, '.env'), 'AGENT_TEXT_LANG="de"\n')
    const r = spawnSync('bash', ['-c', '. "$1"; _atl_read "$2"; printf "|"; agent_text_lang "$2"', '_', join(ROOT, 'scripts/lib/persona-template.sh'), dir], { encoding: 'utf8' })
    expect(r.stdout).toBe('en|en')
  })
})
