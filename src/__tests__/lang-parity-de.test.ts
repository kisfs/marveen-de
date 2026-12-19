// Guards the German dashboard file (web/lang/de.js) against en.js, the source the translation follows.
// Same loader shim as lang-parity.test.ts: shim window, import the classic scripts for their window._i18n side effect.
import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))

let en: Record<string, string>
let de: Record<string, string>

beforeAll(async () => {
  ;(globalThis as unknown as { window: Record<string, unknown> }).window ||= {} as Record<string, unknown>
  await import(/* @vite-ignore */ '../../web/lang/en.js' as string)
  await import(/* @vite-ignore */ '../../web/lang/de.js' as string)
  const i18n = (globalThis as unknown as { window: { _i18n: Record<string, Record<string, string>> } }).window._i18n
  en = i18n.en
  de = i18n.de
})

describe('lang parity (de.js vs en.js)', () => {
  it('de.js defines exactly the en.js key set', () => {
    const enKeys = new Set(Object.keys(en))
    const deKeys = new Set(Object.keys(de))
    expect([...enKeys].filter((k) => !deKeys.has(k)), 'keys missing from de.js').toEqual([])
    expect([...deKeys].filter((k) => !enKeys.has(k)), 'keys only in de.js').toEqual([])
  })

  it('matching keys carry the same {placeholder} token sets', () => {
    const tokens = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',')
    const mismatches = Object.keys(en)
      .filter((k) => k in de && tokens(en[k]) !== tokens(de[k]))
      .map((k) => `${k}: en[${tokens(en[k])}] vs de[${tokens(de[k])}]`)
    expect(mismatches).toEqual([])
  })

  it('no duplicate key literals in de.js', () => {
    const src = readFileSync(join(__dirname, '../../web/lang/de.js'), 'utf-8')
    const keys = [...src.matchAll(/^\s*'([^']+)':/gm)].map((m) => m[1])
    const seen = new Set<string>()
    const dupes = keys.filter((k) => (seen.has(k) ? true : (seen.add(k), false)))
    expect(dupes).toEqual([])
  })

  it('no empty values and no script-capable markup that en.js does not have', () => {
    const risky = /<script|<iframe|javascript:|\son\w+\s*=/i
    for (const [k, v] of Object.entries(de)) {
      expect(v, `de ${k}`).toBeTruthy()
      if (risky.test(v)) expect(risky.test(en[k] ?? ''), `de ${k} adds risky markup`).toBe(true)
    }
  })

  it('the static route allowlist serves de.js', () => {
    const src = readFileSync(join(__dirname, '../web/routes/static.ts'), 'utf-8')
    expect(src).toContain("langFile === 'de.js'")
  })
})
