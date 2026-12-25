// LANGDESYNC1222: the shared CLAUDE.md sections of a new sub-agent on a German install (claudeMdFixedSections, split off
// the creation prompt by upstream #3700), and that agentOwnText() leaves none of them in the agent's own part.
import { describe, it, expect, vi } from 'vitest'

vi.mock('../web/agent-text-lang.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../web/agent-text-lang.js')>()
  return { ...orig, agentTextLang: () => 'en', ownerTextLang: () => 'de' }
})

describe('the shared sections on a German install', () => {
  it('are German, name the agent, and are dropped whole by agentOwnText', async () => {
    const { claudeMdFixedSections } = await import('../web/agent-scaffold.js')
    const { agentOwnText } = await import('../web/agent-own-text.js')
    const fixed = await claudeMdFixedSections('proba')
    for (const h of ['## Gedächtnissystem', '## Geplante Aufgaben', '## Deferred-Laden von MCP-Tools', '## Die erste Nachricht', '## Flottenregeln']) expect(fixed).toContain(h)
    expect(fixed).not.toContain('AGENT_NAME')
    expect(fixed).not.toContain('Memoria rendszer')
    expect(agentOwnText('# Proba\nIch bin ein Agent.\n\n' + fixed).trim()).toBe('# Proba\nIch bin ein Agent.')
  })
  it('the creation prompt carries them to read, not to write', async () => {
    const { buildClaudeMdPromptDe } = await import('../web/agent-scaffold-de.js')
    const p = buildClaudeMdPromptDe({ name: 'proba', description: 'x', model: 'm', ownerName: 'Anna', fixed: 'FIX-TEXT' })
    expect(p).toContain('<appended_sections>\nFIX-TEXT\n</appended_sections>')
    expect(p).toContain('übernimm NICHTS davon')
    expect(p).not.toContain('MUSS am Ende')
  })
})
