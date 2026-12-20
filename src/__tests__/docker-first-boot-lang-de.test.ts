// DOCKERLANGDE1210: docker/first-boot.sh normalises MARVEEN_LANG=de to en for .lang (every reader of .lang sees hu|en),
// but the persona decision must see the raw value, or a Docker de install never gets AGENT_TEXT_LANG=de (the German
// approval texts) nor the German persona. The REAL text of first-boot.sh is run: the language lines (from the raw-value
// line, or the normalisation where there is none, through the .lang write) and the persona() definition, over a temp
// install with the real scripts/lib/persona-template.sh and stub templates.
import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const ROOT = join(__dirname, '..', '..')
const LINES = readFileSync(join(ROOT, 'docker', 'first-boot.sh'), 'utf-8').split('\n')

function langBlock(): string {
  const start = LINES.findIndex((l) => l.startsWith('MARVEEN_LANG_RAW=') || l.startsWith('case "${MARVEEN_LANG:-}"'))
  const end = LINES.findIndex((l, i) => i > start && l.startsWith('[ -f .lang ]'))
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return LINES.slice(start, end + 1).join('\n')
}
function personaDef(): string {
  const l = LINES.find((x) => x.startsWith('persona() {'))
  expect(l).toBeDefined()
  return l!
}

let base: string | null = null
afterEach(() => {
  if (base !== null) rmSync(base, { recursive: true, force: true })
  base = null
})

function boot(opts: { lang?: string; dotLang?: string; withDe?: boolean }) {
  base = mkdtempSync(join(tmpdir(), 'dfb-de-'))
  const install = join(base, 'opt-marveen')
  mkdirSync(join(install, 'scripts', 'lib'), { recursive: true })
  cpSync(join(ROOT, 'scripts', 'lib', 'persona-template.sh'), join(install, 'scripts', 'lib', 'persona-template.sh'))
  for (const d of ['', 'en', ...(opts.withDe === false ? [] : ['de'])]) {
    mkdirSync(join(install, 'templates', d), { recursive: true })
    writeFileSync(join(install, 'templates', d, 'CLAUDE.md.template'), `tpl:${d || 'hu'}\n`)
    writeFileSync(join(install, 'templates', d, 'SOUL.md.template'), `soul:${d || 'hu'}\n`)
  }
  writeFileSync(join(install, '.env'), 'MAIN_AGENT_ID=marveen\n')
  if (opts.dotLang !== undefined) writeFileSync(join(install, '.lang'), opts.dotLang)
  const script = ['set -u', `INSTALL_DIR=${JSON.stringify(install)}`, 'cd "$INSTALL_DIR"', langBlock(), personaDef(),
    'printf "claude=%s\\n" "$(persona CLAUDE.md.template)"', 'printf "soul=%s\\n" "$(persona SOUL.md.template)"'].join('\n')
  const env: Record<string, string> = { PATH: '/usr/bin:/bin' }
  if (opts.lang !== undefined) env.MARVEEN_LANG = opts.lang
  const r = spawnSync('bash', ['-c', script], { env, encoding: 'utf-8' })
  expect(r.stderr).toBe('')
  expect(r.status).toBe(0)
  const out = Object.fromEntries(r.stdout.trim().split('\n').map((l) => l.split('=')))
  const keys = readFileSync(join(install, '.env'), 'utf-8').split('\n').filter((l) => l.startsWith('AGENT_TEXT_LANG='))
  return {
    claude: (out.claude as string).replace(install + '/', ''),
    soul: (out.soul as string).replace(install + '/', ''),
    keys,
    dotLang: existsSync(join(install, '.lang')) ? readFileSync(join(install, '.lang'), 'utf-8') : null,
  }
}

describe('docker/first-boot.sh: a de container keeps de for the persona decision (DOCKERLANGDE1210)', () => {
  it('MARVEEN_LANG=de: .lang is en, the key is de, the German persona is rendered', () => {
    const r = boot({ lang: 'de' })
    expect(r.dotLang).toBe('en\n')
    expect(r.keys).toEqual(['AGENT_TEXT_LANG=de'])
    expect(r.claude).toBe('templates/de/CLAUDE.md.template')
    expect(r.soul).toBe('templates/de/SOUL.md.template')
  })
  it('MARVEEN_LANG=de on an image without templates/de: the key is de, the persona English', () => {
    const r = boot({ lang: 'de', withDe: false })
    expect(r.keys).toEqual(['AGENT_TEXT_LANG=de'])
    expect(r.claude).toBe('templates/en/CLAUDE.md.template')
  })
  it.each<[string | undefined, string, string, string]>([
    ['en', 'en\n', 'AGENT_TEXT_LANG=en', 'templates/en/CLAUDE.md.template'],
    ['hu', 'hu\n', 'AGENT_TEXT_LANG=hu', 'templates/CLAUDE.md.template'],
    [undefined, 'en\n', 'AGENT_TEXT_LANG=en', 'templates/en/CLAUDE.md.template'],
    ['fr', 'en\n', 'AGENT_TEXT_LANG=en', 'templates/en/CLAUDE.md.template'],
  ])('MARVEEN_LANG=%s: unchanged (.lang %j, %s, %s)', (lang, dotLang, key, claude) => {
    const r = boot({ lang })
    expect(r.dotLang).toBe(dotLang)
    expect(r.keys).toEqual([key])
    expect(r.claude).toBe(claude)
  })
  it('an existing volume (.lang already written) without MARVEEN_LANG decides from .lang, as before', () => {
    const r = boot({ dotLang: 'hu\n' })
    expect(r.keys).toEqual(['AGENT_TEXT_LANG=hu'])
    expect(r.claude).toBe('templates/CLAUDE.md.template')
  })
})
