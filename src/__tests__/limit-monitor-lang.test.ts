// LIMITMONLANG1210: limit-monitor.sh and scripts/lib/quota-check.py alert the owner in the install's owner language
// (AGENT_TEXT_LANG: hu without the key, en, and de only on the raw key de), and the Hungarian text stays byte-identical
// to the old fixed one. Both alert paths are driven end to end with a stubbed curl: the measured quota path and the
// text-signal fallback.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawnSync } from 'child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const ROOT = join(__dirname, '..', '..')
const FAKE_TOKEN = '1234567890:TESTTOKENTESTTOKEN'

let stage: string

beforeEach(() => {
  stage = mkdtempSync(join(tmpdir(), 'limit-lang-'))
})
afterEach(() => {
  rmSync(stage, { recursive: true, force: true })
})

function setup(envLines: string, opts: { withPersonaLib?: boolean } = {}): string {
  const scripts = join(stage, 'scripts')
  mkdirSync(join(scripts, 'lib'), { recursive: true })
  mkdirSync(join(stage, 'store'), { recursive: true })
  cpSync(join(ROOT, 'scripts', 'limit-monitor.sh'), join(scripts, 'limit-monitor.sh'))
  const libs = ['send-telegram.sh', 'owner-chat.sh', 'content-hash.sh', 'quota-check.py']
  if (opts.withPersonaLib !== false) libs.push('persona-template.sh')
  for (const l of libs) cpSync(join(ROOT, 'scripts', 'lib', l), join(scripts, 'lib', l))
  writeFileSync(join(stage, '.env'), `MAIN_AGENT_ID=testbot\nBOT_NAME=Testbot\nALLOWED_CHAT_ID=42\n${envLines}`)
  mkdirSync(join(stage, '.claude', 'channels', 'telegram'), { recursive: true })
  writeFileSync(join(stage, '.claude', 'channels', 'telegram', '.env'), `TELEGRAM_BOT_TOKEN=${FAKE_TOKEN}\n`)
  const bin = join(stage, 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'curl'), '#!/bin/bash\nfor a in "$@"; do printf \'%s\\0\' "$a"; done >> "$CURL_ARGV_LOG"\ncat >/dev/null\nprintf \'{"ok":true}\'\n')
  writeFileSync(join(bin, 'tmux'), '#!/bin/bash\nexit 1\n')
  writeFileSync(join(bin, 'md5sum'), '#!/bin/bash\ninput=$(cat)\nprintf \'%s  -\\n\' "stubhash$(printf \'%s\' "$input" | wc -c | tr -d \' \')"\n')
  for (const b of ['curl', 'tmux', 'md5sum']) chmodSync(join(bin, b), 0o755)
  return bin
}

const textSignal = () => writeFileSync(join(stage, 'store', 'channels.log'), 'usage limit reached -- upgrade or wait\n')

const RESETS = Math.floor(Date.now() / 1000) + 3600
const quotaReading = () =>
  writeFileSync(join(stage, 'store', '.claude-rate-limits.json'), JSON.stringify({
    written_at: Math.floor(Date.now() / 1000),
    rate_limits: { five_hour: { used_percentage: 95, resets_at: RESETS } },
  }))

function sentText(bin: string): string {
  const r = spawnSync('/bin/bash', [join(stage, 'scripts', 'limit-monitor.sh')], {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: stage, LC_ALL: 'C', CURL_ARGV_LOG: join(stage, 'curl-argv.log') },
    encoding: 'utf-8',
    timeout: 20000,
  })
  expect(r.status).toBe(0)
  const argv = readFileSync(join(stage, 'curl-argv.log'), 'utf-8').split('\0')
  const text = argv.find(a => a.startsWith('text='))
  expect(text).toBeDefined()
  return text!.slice('text='.length)
}

const HU_FALLBACK = `⚠️ LIMIT-FIGYELMEZTETÉS (Testbot monitor)
A logokban/sessionben limit-jel jelent meg:

usage limit reached -- upgrade or wait

Lehet hogy közeledünk vagy elértük a Claude előfizetés keretét. Ha kell, ritkítom a heartbeatet vagy szünetet tartok. Nézd meg a sessiont ha tudod.`

describe('limit-monitor.sh text-signal alert: the owner language', () => {
  it('without the key: the old Hungarian text, byte for byte', () => {
    const bin = setup('')
    textSignal()
    expect(sentText(bin)).toBe(HU_FALLBACK)
  })
  it('AGENT_TEXT_LANG=hu: the same Hungarian text', () => {
    const bin = setup('AGENT_TEXT_LANG=hu\n')
    textSignal()
    expect(sentText(bin)).toBe(HU_FALLBACK)
  })
  it('AGENT_TEXT_LANG=en: English, with the signal', () => {
    const bin = setup('AGENT_TEXT_LANG=en\n')
    textSignal()
    const t = sentText(bin)
    expect(t.startsWith('⚠️ LIMIT WARNING (Testbot monitor)\n')).toBe(true)
    expect(t).toContain('\n\nusage limit reached -- upgrade or wait\n\n')
    expect(t).not.toMatch(/[áéíóöőúüű]|keret/)
  })
  it('AGENT_TEXT_LANG=de: German, with the signal', () => {
    const bin = setup('AGENT_TEXT_LANG="de"\n')
    textSignal()
    const t = sentText(bin)
    expect(t.startsWith('⚠️ LIMIT-WARNUNG (Testbot-Monitor)\n')).toBe(true)
    expect(t).toContain('\n\nusage limit reached -- upgrade or wait\n\n')
    expect(t).toContain('Kontingent des Claude-Abos')
  })
  it('another code (fr) is English, as every other reader serves it', () => {
    const bin = setup('AGENT_TEXT_LANG=fr\n')
    textSignal()
    expect(sentText(bin).startsWith('⚠️ LIMIT WARNING ')).toBe(true)
  })
  it('without scripts/lib/persona-template.sh: Hungarian, as before', () => {
    const bin = setup('AGENT_TEXT_LANG=de\n', { withPersonaLib: false })
    textSignal()
    expect(sentText(bin)).toBe(HU_FALLBACK)
  })
  it('the monitor does not alert on its own en/de header shown in a pane or log', () => {
    for (const [lang, head] of [['en', 'LIMIT WARNING'], ['de', 'LIMIT-WARNUNG']]) {
      const bin = setup(`AGENT_TEXT_LANG=${lang}\n`)
      writeFileSync(join(stage, 'store', 'channels.log'), `⚠️ ${head} (Testbot monitor) usage limit reached\n`)
      const r = spawnSync('/bin/bash', [join(stage, 'scripts', 'limit-monitor.sh')], {
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: stage, CURL_ARGV_LOG: join(stage, 'curl-argv.log') },
        encoding: 'utf-8',
        timeout: 20000,
      })
      expect(r.status).toBe(0)
      expect(readFileSync(join(stage, 'store', '.limit-monitor-heartbeat'), 'utf-8')).toMatch(/^ok /)
      rmSync(join(stage, 'store'), { recursive: true, force: true })
      rmSync(join(stage, 'scripts'), { recursive: true, force: true })
    }
  })
})

describe('limit-monitor.sh measured quota alert: the owner language', () => {
  it('without the key: the old Hungarian frame and line', () => {
    const bin = setup('')
    quotaReading()
    const t = sentText(bin)
    expect(t).toMatch(/^‼️ CLAUDE KERET \(Testbot monitor\)\n\n5 oras keret: 95% elhasznalva \(nullazodik: \d\d-\d\d \d\d:\d\d\)\n\nEzt Claude nelkul mertem, a status line altal kiadott szamokbol\. Ha elfogy, az agensek nem tudnak valaszolni a keret nullazodasaig\.$/)
  })
  it('AGENT_TEXT_LANG=en: English frame and line', () => {
    const bin = setup('AGENT_TEXT_LANG=en\n')
    quotaReading()
    expect(sentText(bin)).toMatch(/^‼️ CLAUDE QUOTA \(Testbot monitor\)\n\n5-hour window: 95% used \(resets: \d\d [A-Z][a-z]{2} \d\d:\d\d\)\n\nMeasured without Claude/)
  })
  it('AGENT_TEXT_LANG=de: German frame and line, UTF-8 even under LC_ALL=C', () => {
    const bin = setup('AGENT_TEXT_LANG=de\n')
    quotaReading()
    expect(sentText(bin)).toMatch(/^‼️ CLAUDE-KONTINGENT \(Testbot-Monitor\)\n\n5-Stunden-Fenster: 95 % verbraucht \(wird zurückgesetzt: \d\d\.\d\d\. \d\d:\d\d\)\n\nOhne Claude-Aufruf gemessen/)
  })
})

describe('quota-check.py QUOTA_LANG', () => {
  const run = (lang?: string) => {
    const file = join(stage, 'q.json')
    writeFileSync(file, JSON.stringify({
      written_at: Math.floor(Date.now() / 1000),
      rate_limits: { five_hour: { used_percentage: 95, resets_at: RESETS }, seven_day: { used_percentage: 91, resets_at: RESETS } },
    }))
    const env: Record<string, string> = { PATH: '/usr/bin:/bin', LC_ALL: 'C', QUOTA_FILE: file, QUOTA_WARN_PCT: '90' }
    if (lang !== undefined) env.QUOTA_LANG = lang
    return spawnSync('python3', [join(ROOT, 'scripts', 'lib', 'quota-check.py')], { env, encoding: 'utf-8' })
  }
  it('unset, hu and an unknown value print the same Hungarian line', () => {
    const base = run()
    expect(base.status).toBe(0)
    expect(base.stdout).toMatch(/^HIT\t[^\t]+\t5 oras keret: 95% elhasznalva \(nullazodik: [^)]+\) \/ heti keret: 91% elhasznalva \(nullazodik: [^)]+\)\n$/)
    expect(run('hu').stdout).toBe(base.stdout)
    expect(run('xx').stdout).toBe(base.stdout)
  })
  it('the dedupe key does not depend on the language', () => {
    const key = (o: string) => o.split('\t')[1]
    expect(key(run('de').stdout)).toBe(key(run().stdout))
    expect(key(run('en').stdout)).toBe(key(run().stdout))
  })
  it('de prints UTF-8 under LC_ALL=C', () => {
    const r = run('de')
    expect(r.status).toBe(0)
    expect(r.stderr).toBe('')
    expect(r.stdout).toContain('5-Stunden-Fenster: 95 % verbraucht (wird zurückgesetzt: ')
    expect(r.stdout).toContain(' / Wochenfenster: 91 % verbraucht')
  })
})
