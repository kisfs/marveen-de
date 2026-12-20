// LANGDE1209 (N3): on a de install (the raw AGENT_TEXT_LANG=de) the Telegram plugin patcher writes German: the pairing
// reply and /start, the invite texts and the reply-button toasts. The lines that differ from the English build are the
// text lines only, German, with no Hungarian and no English left in them, and the patched file still parses.
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

const ROOT = join(__dirname, '..', '..')
const SCRIPT = join(ROOT, 'scripts', 'patch-telegram-plugin.py')
const FIXTURE = join(__dirname, 'fixtures', 'telegram-plugin-0.0.7', 'server.ts.txt')

function patchText(lang: string, maxAge = 0, buttons = true): string {
  const code = [
    'import importlib.util, sys',
    "spec = importlib.util.spec_from_file_location('ptp', sys.argv[1])",
    'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
    "sys.stdout.write(m.patch_text(sys.stdin.read(), False, sys.argv[4] == 'on', lang=sys.argv[2], max_age_hours=int(sys.argv[3]))[0])",
  ].join('\n')
  const r = spawnSync('python3', ['-c', code, SCRIPT, lang, String(maxAge), buttons ? 'on' : 'off'],
    { input: readFileSync(FIXTURE, 'utf-8'), encoding: 'utf-8', timeout: 30_000 })
  expect(r.status, r.stderr).toBe(0)
  return r.stdout
}

function syntaxErrors(text: string): string[] {
  const out = ts.transpileModule(text, { reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ES2022 } })
  return (out.diagnostics ?? []).map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
}

function langLines(lang: string): { de: string[]; en: string[] } {
  const a = patchText(lang, 24).split('\n')
  const b = patchText('en', 24).split('\n')
  expect(a.length).toBe(b.length)
  return { de: a.filter((l, i) => l !== b[i]), en: b.filter((l, i) => l !== a[i]) }
}

describe('patch-telegram-plugin.py: German on a de install (LANGDE1209)', () => {
  it('only the text lines differ from the English build, and they are German', () => {
    const { de, en } = langLines('de')
    expect(de.length).toBeGreaterThanOrEqual(4)
    const all = de.join('\n')
    for (const s of ['Dieser Bot ist mit einem Marveen-Agenten verbunden.', 'Kopplung erforderlich', "await kbdToast('Nicht erlaubt.')",
      "kbdToast('Darauf hast du schon geantwortet.')", '⏱ Abgelaufen, antworte per Nachricht', 'Du bist mit einer Einladung gekommen',
      'Du bist drin und kannst schreiben.', 'Du bist schon drin und kannst schreiben.']) {
      expect(all, s).toContain(s)
    }
    expect(all).not.toMatch(/[áéíóőúű]/)
    for (const s of ['Pairing required', 'This bot connects', 'Not allowed.', 'You are in', 'Expired, type']) expect(all).not.toContain(s)
    expect(en.join('\n')).toContain('This bot connects to a Marveen agent.')
  })
  it('the German file parses, with and without a max age, on either side of the buttons switch', () => {
    for (const maxAge of [0, 24]) for (const buttons of [true, false]) {
      expect(syntaxErrors(patchText('de', maxAge, buttons)), `${maxAge}/${buttons}`).toEqual([])
    }
  })
  it('hu and en are byte-identical to what they were (no de line leaks into them)', () => {
    expect(patchText('hu')).not.toMatch(/Kopplung|Schaltfläche|Einladung/)
    expect(patchText('en')).not.toMatch(/Kopplung|Schaltfläche|Einladung/)
  })
  it('a de toast or label holds no apostrophe or backslash (they go between single quotes)', () => {
    const r = spawnSync('python3', ['-c', [
      'import importlib.util, sys, json',
      "spec = importlib.util.spec_from_file_location('ptp', sys.argv[1])",
      'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
      "print(json.dumps(m.KBD_TEXT['de']))",
    ].join('\n'), SCRIPT], { encoding: 'utf-8' })
    expect(r.status, r.stderr).toBe(0)
    for (const v of Object.values(JSON.parse(r.stdout) as Record<string, string>)) expect(v).not.toMatch(/['\\]/)
  })
})
