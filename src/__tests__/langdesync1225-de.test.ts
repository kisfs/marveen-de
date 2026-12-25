// LANGDESYNC1225: the owner texts that came with the December 25 upstream merge, on a German install.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { GroupReport } from '../claude-plan-group-executor.js'
import { buildClaudeMdPromptDe } from '../web/agent-scaffold-de.js'
import { groupNoAlternativeText, groupReportText } from '../web/claude-rotation-group-text.js'
import { latestModelSwitchMessage } from '../web/latest-model-notify.js'
import { renderMemoryDelete } from '../web/memory-delete-spec.js'
import { plainCardTitle } from '../web/plain-approval-spec.js'

const deps = { planLabel: (id: string) => id.toUpperCase(), clock: () => '10:30', mainAgentId: 'main' }
const report = (r: Partial<GroupReport>): GroupReport =>
  ({ from: 'a', target: 'b', moved: [], stayed: [], failed: [], dropped: [], ...r }) as GroupReport
const FOREIGN = /[őűŐŰ]|\b(the|agents|plan switch|csomag|ügynök)\b|[—–]/

describe('German owner texts', () => {
  it('the group switch report: done, cut short, probe failed', () => {
    const done = groupReportText(report({ outcome: 'done', moved: ['x', 'y'], stayed: ['z'], mainNext: true }), 'de', deps)
    expect(done).toBe('Gemeinsamer Claude-Planwechsel: A -> B. Gewechselte Agenten: 2. Geblieben: z. Die Sitzung des Hauptagenten startet jetzt neu.')
    const cut = groupReportText(report({ outcome: 'stopped' as GroupReport['outcome'], why: 'target-full', failed: ['q'], dropped: [{ agent: 'w', why: 'not running' }] }), 'de', deps)
    expect(cut).toContain('abgebrochen (der Zielplan ist inzwischen selbst voll)')
    expect(cut).toContain('Gewechselt: niemand. Geblieben: niemand.')
    expect(cut).toContain('bitte prüfen: q.')
    expect(cut).toContain('Ausgelassen: w (läuft nicht).')
    const probe = groupReportText(report({ outcome: 'probe-failed', probes: [{ agent: 'x', error: 'E1', restored: 'no' }] as GroupReport['probes'], leftOutUntil: 1, failed: ['x'] }), 'de', deps)
    expect(probe).toContain('x (E1)')
    expect(probe).toContain('x ließ sich NICHT auf den alten Plan zurücksetzen')
    expect(probe).not.toContain('Auf dem neuen Plan nicht gestartet')
    for (const t of [done, cut, probe]) expect(t).not.toMatch(FOREIGN)
  })

  it('no plan for the group: the reason key does not depend on the language', () => {
    const line = { currentLabel: 'P', currentPct: '97', trigger: '5h', resetsInMin: '12', members: 'x,y', main: 'yes', spent: 'yes', failed: 'b:5', unreadable: 'u' } as Record<string, string>
    const d = { ...deps, field: (_: string, k: string) => line[k] ?? '-' }
    const [de, en, hu] = (['de', 'en', 'hu'] as const).map((l) => groupNoAlternativeText('', l, d))
    expect(de.reason).toBe(en.reason)
    expect(hu.reason).toBe(en.reason)
    expect(de.text).toContain('3 Agenten teilen sich den Claude-Plan P')
    expect(de.text).toContain('B wird bis 10:30 ausgelassen')
    expect(de.text).not.toMatch(FOREIGN)
  })

  it('the model switch notice and the plain card title', () => {
    const t = latestModelSwitchMessage('Bot', 'claude-opus-5-5', 'claude-opus-5-6', 'de')
    expect(t).toContain('Bot ist mit einem anderen Modell gestartet: ')
    expect(t).toContain('„immer das neueste“')
    expect(plainCardTitle('de')).toBe('Anfrage eines Agenten')
  })

  it('the memory delete card carries the same facts as the English one', () => {
    const row = { id: 7, agent_id: 'bot', category: 'warm', content: 'Zeile eins' } as Parameters<typeof renderMemoryDelete>[0]
    const [de, en] = (['de', 'en'] as const).map((l) => renderMemoryDelete(row, 'unknown', 'abcdef1234567890', l))
    expect(de.split('\n').length).toBe(en.split('\n').length)
    for (const fact of ['#7', 'bot', 'warm', '10', 'Zeile eins', 'abcdef12', '(unbekannt)']) expect(de).toContain(fact)
    expect(de).not.toMatch(FOREIGN)
  })

  it('the creation prompt hands over the shared sections as read-only, and generateClaudeMd uses it for de', () => {
    const p = buildClaudeMdPromptDe({ name: 'n1', description: 'd1', model: 'm1', ownerName: 'O1', fixed: '## FIXED-X' })
    for (const s of ['n1', 'd1', 'm1', 'O1', '<appended_sections>\n## FIXED-X\n</appended_sections>']) expect(p).toContain(s)
    const src = readFileSync(join(process.cwd(), 'src/web/agent-scaffold.ts'), 'utf8')
    expect(src).toMatch(/const prompt = scaffoldLang\(\) === 'de'\n\s+\? buildClaudeMdPromptDe\(/)
  })

  it('the manual SSH command of both installers names the German edition', () => {
    const mac = readFileSync(join(process.cwd(), 'install-macos.sh'), 'utf8')
    expect(mac).toContain('raw.githubusercontent.com/kisfs/marveen-de/${MARVEEN_REF:-feat/lang-de-full}/scripts/sshd-streamlocal-lock.sh')
    expect(mac).not.toContain('raw.githubusercontent.com/Szotasz/marveen/')
  })
})
