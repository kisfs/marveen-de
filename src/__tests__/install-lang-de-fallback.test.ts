// LANGFALLBACKEN1209: the installer's language path for a language other than hu/en. Hungarian only for hu; de gets the
// German lines; any other language code gets the English line per key; .lang is written hu or en only.
import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(__dirname, '..', '..')

function t(lang: string, key: string): string {
  const r = spawnSync('bash', ['-c', '. "$1"; _t "$2"', '_', join(ROOT, 'install-lang.sh'), key], {
    env: { PATH: process.env.PATH ?? '', MARVEEN_LANG: lang },
    encoding: 'utf8',
  })
  expect(r.status, r.stderr).toBe(0)
  return r.stdout
}

describe('install-lang.sh _t: the language fallback (LANGFALLBACKEN1209)', () => {
  it('without MARVEEN_LANG the German edition speaks de (LANGDEDEFAULT1219)', () => {
    const r = spawnSync('bash', ['-c', '. "$1"; _t section_1', '_', join(ROOT, 'install-lang.sh')], {
      env: { PATH: process.env.PATH ?? '' },
      encoding: 'utf8',
    })
    expect(r.stdout).toBe('[1/7] Voraussetzungen werden geprüft...\n')
  })
  it('hu and en as before', () => {
    expect(t('hu', 'section_1')).toBe('[1/7] Előfeltételek ellenőrzése...\n')
    expect(t('en', 'section_1')).toBe('[1/7] Checking prerequisites...\n')
  })
  it('de has its own line', () => {
    expect(t('de', 'section_1')).toBe('[1/7] Voraussetzungen werden geprüft...\n')
  })
  it('another language code gets the English line, never the Hungarian one or the bare key', () => {
    expect(t('fr', 'section_1')).toBe('[1/7] Checking prerequisites...\n')
  })
  it('an unknown key is still the key itself, in every language', () => {
    for (const l of ['hu', 'en', 'de', 'fr']) expect(t(l, 'no_such_key'), l).toBe('no_such_key\n')
  })
})

describe('install.sh language choice: .lang is hu or en (LANGFALLBACKEN1209)', () => {
  let dir = ''
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

  // The language block of install.sh only (up to the OS switch), run in a temp dir, so nothing is installed.
  function choose(input: string, env: Record<string, string> = {}): { lang: string; file: string } {
    dir = mkdtempSync(join(tmpdir(), 'langsel-'))
    const src = readFileSync(join(ROOT, 'install.sh'), 'utf8')
    const head = src.slice(0, src.indexOf('case "$(uname -s)" in'))
    writeFileSync(join(dir, 'head.sh'), head + '\nprintf "%s" "$MARVEEN_LANG"\n')
    copyFileSync(join(ROOT, 'install-lang.sh'), join(dir, 'install-lang.sh'))
    const r = spawnSync('bash', [join(dir, 'head.sh')], { input, env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(0)
    return { lang: r.stdout.split('\n').pop() ?? '', file: readFileSync(join(dir, '.lang'), 'utf8') }
  }

  // LANGDEDEFAULT1219: the German edition offers Deutsch first and takes it as the default; English keeps number 2.
  it('1 / 2 / 3: de, en, hu', () => {
    expect(choose('1\n')).toEqual({ lang: 'de', file: 'en\n' })
    expect(choose('2\n')).toEqual({ lang: 'en', file: 'en\n' })
    expect(choose('3\n')).toEqual({ lang: 'hu', file: 'hu\n' })
  })
  it('default (empty answer or anything else): the installer speaks de, .lang is en', () => {
    expect(choose('\n')).toEqual({ lang: 'de', file: 'en\n' })
    expect(choose('x\n')).toEqual({ lang: 'de', file: 'en\n' })
  })
  it('MARVEEN_LANG=de from the environment: the same', () => {
    expect(choose('', { MARVEEN_LANG: 'de' })).toEqual({ lang: 'de', file: 'en\n' })
  })
})
