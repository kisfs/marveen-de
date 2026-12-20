import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, relative } from 'node:path'
import { seedDeRel, seedSourceFor } from '../web/seed-lang.js'

// LANGDESEED1220: an install of the German edition keeps AGENT_TEXT_LANG=de (persona-template.sh), and every seeder
// reads i18n/de/<rel> for a seeded Markdown file <rel> when that exists, else the English version (i18n/en/<rel>), else
// the file itself. hu and en installs are untouched (seed-lang-en.test.ts pins them); this file pins the de path: the
// helper (shell and TS agree), the update refresh (a whole untouched dir follows, an edited one keeps its language), and
// the Docker first boot.

const ROOT = join(__dirname, '..', '..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf-8')
const UPDATE = read('update.sh')
const SHELL_SRC = UPDATE + '\n' + read('scripts/lib/seed-refresh.sh')

function sliceShellFn(src: string, name: string): string {
  const start = src.indexOf(`\n${name}() {`)
  if (start < 0) throw new Error(`${name}() not found`)
  const end = src.indexOf('\n}\n', start)
  return src.slice(start + 1, end + 3)
}

const FUNCS = ['render_seed_template', 'render_seeded_task_config', 'render_seed_stream', 'seed_copy_is_untouched', 'render_seed_file',
  'seed_en_file', 'seed_de_file', 'seed_lang_file', 'seed_copy_is_untouched_any', 'seed_refresh_dir_lang', 'sched_pre_verify_once',
  'refresh_one_seed_file', 'refresh_untouched_seeds', 'run_seed_refresh', 'seed_refresh_groups', 'seed_tracked_files', 'sched_task_verified_ok',
  'sched_task_all_shipped', 'register_refreshed_schedule']
  .map((n) => sliceShellFn(SHELL_SRC, n)).join('\n')

function git(dir: string, args: string[]): void {
  execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' })
}

function put(root: string, rel: string, text: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), text)
}

const HU1 = {
  'seed-skills/demo/SKILL.md': 'skill hu v1\n',
  'seed-skills/demo/references/r.md': 'ref hu v1\n',
  'seed-scheduled-tasks/task1/SKILL.md': 'task hu v1 {{MAIN_AGENT_ID}}\n',
  'seed-scheduled-tasks/task1/references/ref.md': 'tref hu v1 {{BOT_NAME}}\n',
}
const HU2: Record<string, string> = {
  'seed-skills/demo/SKILL.md': 'skill hu v2\n',
  'seed-skills/demo/references/r.md': 'ref hu v2\n',
  'seed-scheduled-tasks/task1/SKILL.md': 'task hu v2 {{MAIN_AGENT_ID}}\n',
  'seed-scheduled-tasks/task1/references/ref.md': 'tref hu v2 {{BOT_NAME}}\n',
}
const EN2: Record<string, string> = {
  'seed-skills/demo/SKILL.md': 'skill en v2\n',
  'seed-skills/demo/references/r.md': 'ref en v2\n',
  'seed-scheduled-tasks/task1/SKILL.md': 'task en v2 {{MAIN_AGENT_ID}}\n',
  'seed-scheduled-tasks/task1/references/ref.md': 'tref en v2 {{BOT_NAME}}\n',
}
// The German mirror lacks one file on purpose: that one falls back to English.
const DE2: Record<string, string> = {
  'seed-skills/demo/SKILL.md': 'skill de v2\n',
  'seed-skills/demo/references/r.md': 'ref de v2\n',
  'seed-scheduled-tasks/task1/SKILL.md': 'task de v2 {{MAIN_AGENT_ID}}\n',
}
const NO_DE = 'seed-scheduled-tasks/task1/references/ref.md'
const render = (t: string) => t.replace(/\{\{MAIN_AGENT_ID\}\}/g, 'marveen').replace(/\{\{BOT_NAME\}\}/g, 'Marveen')

/** An install with a two-commit seed history (v1 Hungarian; v2 Hungarian + its English and German mirrors). */
function makeInstall(lang: string | undefined) {
  const base = mkdtempSync(join(tmpdir(), 'seedlangde-'))
  const install = join(base, 'install')
  const home = join(base, 'home')
  mkdirSync(install, { recursive: true })
  mkdirSync(join(home, '.claude', 'skills'), { recursive: true })
  mkdirSync(join(home, '.claude', 'scheduled-tasks'), { recursive: true })
  writeFileSync(join(install, '.env'), `MAIN_AGENT_ID=marveen\nBOT_NAME=Marveen\nOWNER_NAME=Owner\nWEB_PORT=3420\n${lang ? `AGENT_TEXT_LANG=${lang}\n` : ''}`)
  for (const f of ['seed-lang.sh', 'persona-template.sh']) put(install, `scripts/lib/${f}`, read(`scripts/lib/${f}`))
  git(install, ['init', '-q'])
  git(install, ['config', 'user.email', 'test@example.invalid'])
  git(install, ['config', 'user.name', 'test'])
  for (const [rel, text] of Object.entries(HU1)) put(install, rel, text)
  git(install, ['add', '-A'])
  git(install, ['commit', '-q', '-m', 'v1'])
  for (const [rel, text] of Object.entries(HU2)) put(install, rel, text)
  for (const [rel, text] of Object.entries(EN2)) put(install, `i18n/en/${rel}`, text)
  for (const [rel, text] of Object.entries(DE2)) put(install, `i18n/de/${rel}`, text)
  git(install, ['add', '-A'])
  git(install, ['commit', '-q', '-m', 'v2'])
  return { base, install, home }
}

const target = (home: string, rel: string) =>
  rel.startsWith('seed-skills/') ? join(home, '.claude', 'skills', rel.slice('seed-skills/'.length))
    : join(home, '.claude', 'scheduled-tasks', rel.slice('seed-scheduled-tasks/'.length))
function seedInstalled(home: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const p = target(home, rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, rel.startsWith('seed-skills/') ? text : render(text))
  }
}
const installedText = (home: string, rel: string) => readFileSync(target(home, rel), 'utf-8')
const shipped = (rel: string, text: string) => (rel.startsWith('seed-skills/') ? text : render(text))

function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (statSync(p).isDirectory()) walk(p)
      else out[relative(root, p)] = readFileSync(p, 'utf-8')
    }
  }
  if (existsSync(root)) walk(root)
  return out
}

function bash(script: string, file: string): { out: string; code: number } {
  writeFileSync(file, script)
  try {
    return { out: execFileSync('bash', [file], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }), code: 0 }
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; status?: number }
    return { out: `${String(err.stdout ?? '')}${String(err.stderr ?? '')}`, code: err.status ?? -1 }
  }
}

const PRELUDE = (install: string, home: string) => [
  'set -u', 'GREEN=""; NC=""; ORANGE=""',
  `INSTALL_DIR="${install}"`, `HOME="${home}"`,
  'MAIN_AGENT_ID=""; BOT_NAME=""; OWNER_NAME=""; WEB_PORT=""; RESEED_FLEET="${RESEED_FLEET:-0}"',
]
const LANG_BLOCK = UPDATE.slice(UPDATE.indexOf('SEED_LANG=hu\nif [ -f "$INSTALL_DIR/scripts/lib/seed-lang.sh" ]'), UPDATE.indexOf('\nrun_seed_refresh\n'))

function refresh(install: string, home: string) {
  return bash([...PRELUDE(install, home), FUNCS, LANG_BLOCK, 'run_seed_refresh'].join('\n') + '\n', join(install, '..', 'probe.sh'))
}

const shell = (install: string, expr: string) =>
  execFileSync('bash', ['-c', `. "${install}/scripts/lib/seed-lang.sh"; ${expr}`], { encoding: 'utf-8' })

describe('the language helper on a de install (LANGDESEED1220)', () => {
  it('AGENT_TEXT_LANG=de -> de; the German version first, the English one for a file without it; shell and TS agree', () => {
    const f = makeInstall('de')
    try {
      expect(shell(f.install, `seed_lang "${f.install}"`)).toBe('de')
      for (const rel of Object.keys(HU2)) {
        const sh = shell(f.install, `seed_src_for "${f.install}" "${rel}" de`)
        expect(sh).toBe(seedSourceFor(f.install, rel, 'de'))
        expect(sh).toBe(join(f.install, 'i18n', rel === NO_DE ? 'en' : 'de', rel))
      }
      expect(shell(f.install, `seed_src_for "${f.install}" "seed-skills/demo/none.md" de`)).toBe(join(f.install, 'seed-skills/demo/none.md'))
      expect(seedDeRel('seed-scheduled-tasks/task1/task-config.json')).toBeNull()
      expect(shell(f.install, 'seed_de_rel "seed-scheduled-tasks/task1/task-config.json"')).toBe('')
    } finally {
      rmSync(f.base, { recursive: true, force: true })
    }
  })

  for (const [lang, want] of [['en', 'en'], ['hu', 'hu'], [undefined, 'hu'], ['fr', 'en'], ['"de"', 'de']] as const) {
    it(`AGENT_TEXT_LANG=${lang ?? '(unset)'} -> ${want}`, () => {
      const f = makeInstall(lang)
      try {
        expect(shell(f.install, `seed_lang "${f.install}"`)).toBe(want)
      } finally {
        rmSync(f.base, { recursive: true, force: true })
      }
    })
  }
})

describe('the update refresh on a de install (LANGDESEED1220)', () => {
  it('untouched Hungarian and English copies become German (English where no German version exists); a second run changes nothing', () => {
    const f = makeInstall('de')
    try {
      seedInstalled(f.home, { ...HU1, 'seed-skills/demo/SKILL.md': EN2['seed-skills/demo/SKILL.md'] })
      const r = refresh(f.install, f.home)
      expect(r.code, r.out).toBe(0)
      for (const rel of Object.keys(HU2)) {
        expect(installedText(f.home, rel)).toBe(shipped(rel, rel === NO_DE ? EN2[rel] : DE2[rel]))
      }
      const before = tree(join(f.home, '.claude'))
      const again = refresh(f.install, f.home)
      expect(again.code, again.out).toBe(0)
      expect(tree(join(f.home, '.claude'))).toEqual(before)
    } finally {
      rmSync(f.base, { recursive: true, force: true })
    }
  })

  it('a dir with an edited file keeps its language; the other dir follows the install', () => {
    const f = makeInstall('de')
    try {
      seedInstalled(f.home, EN2)
      writeFileSync(target(f.home, 'seed-scheduled-tasks/task1/SKILL.md'), 'my own task text\n')
      expect(refresh(f.install, f.home).code).toBe(0)
      expect(installedText(f.home, 'seed-scheduled-tasks/task1/SKILL.md')).toBe('my own task text\n')
      expect(installedText(f.home, NO_DE)).toBe(render(EN2[NO_DE]))
      expect(installedText(f.home, 'seed-skills/demo/SKILL.md')).toBe(DE2['seed-skills/demo/SKILL.md'])
      expect(installedText(f.home, 'seed-skills/demo/references/r.md')).toBe(DE2['seed-skills/demo/references/r.md'])
    } finally {
      rmSync(f.base, { recursive: true, force: true })
    }
  })

  it('an en install never reads the German version', () => {
    const f = makeInstall('en')
    try {
      seedInstalled(f.home, HU1)
      expect(refresh(f.install, f.home).code).toBe(0)
      for (const rel of Object.keys(HU2)) expect(installedText(f.home, rel)).toBe(shipped(rel, EN2[rel]))
    } finally {
      rmSync(f.base, { recursive: true, force: true })
    }
  })

  it('on an en install an untouched German copy counts as shipped and becomes English', () => {
    const f = makeInstall('en')
    try {
      seedInstalled(f.home, { ...EN2, 'seed-skills/demo/SKILL.md': DE2['seed-skills/demo/SKILL.md'] })
      expect(refresh(f.install, f.home).code).toBe(0)
      expect(installedText(f.home, 'seed-skills/demo/SKILL.md')).toBe(EN2['seed-skills/demo/SKILL.md'])
    } finally {
      rmSync(f.base, { recursive: true, force: true })
    }
  })
})

describe('the Docker first boot lays the German versions over the English ones (LANGDESEED1220)', () => {
  it('the skill loop copies i18n/en first and i18n/de after it, on de only', () => {
    const fb = read('docker/first-boot.sh')
    const en = fb.indexOf('if { [ "$SEED_LANG" = en ] || [ "$SEED_LANG" = de ]; } && [ -d "i18n/en/${src%/}" ]; then')
    const de = fb.indexOf('if [ "$SEED_LANG" = de ] && [ -d "i18n/de/${src%/}" ]; then')
    expect(en).toBeGreaterThan(0)
    expect(de).toBeGreaterThan(en)
    expect(fb.slice(de, fb.indexOf('\n  fi\n', de))).toContain('cp "i18n/de/${src%/}/$rel" "$HOME/.claude/skills/$n/$rel"')
  })
})
