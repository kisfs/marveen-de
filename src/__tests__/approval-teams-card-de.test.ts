// LANGDE1209 (N2): on a de install the Teams approval card speaks German: the frame, the buttons, the result cards and
// the two owner alerts. The card has the shape of the English one (only the words differ), the request content (the
// envelope values) is the same, and the card row keeps de, so the click answers in German too.
import { describe, it, expect, beforeEach } from 'vitest'
import { initDatabase, createApproval, getApprovalTeamsCard, type Approval } from '../db.js'
import { renderApprovalCard, renderResultCard, postApprovalCard, teamsCardRoute, type ResultKind, type TeamsCardDeps } from '../web/approval-teams-card.js'
import { contentAnchor } from '../approval-envelope.js'
import type { TeamsCreds } from '../teams-send.js'

const OWNER = '6f1c2d3e-0000-4000-8000-000000000001'
const CREDS: TeamsCreds = { appId: 'app-1', secret: 'sec-1', tenant: '11111111-2222-3333-4444-555555555555' }
const ENV = { to: ['kunde@example.com'], cc: ['kopie@example.com'], bcc: ['blind@example.com'], text: 'Betreff: Angebot\n\nHallo, ...' }
const HU = /[áéíóőúű]|Jóváhagy|Elutasít/
const EN = /Approval needed|Approve\b|Reject\b|Requesting agent|The email text|dashboard\b/

let n = 0
function request(): Approval {
  return createApproval({
    id: `appr-de-${n++}`, agent_id: 'marveen', category: 'email_send', action_description: 'x',
    action_payload: JSON.stringify({ envelope: ENV }), timeout_at: Math.floor(Date.now() / 1000) + 3600, content_hash: contentAnchor(ENV),
  })
}

const strings = (v: unknown): string[] => typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings)
  : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []
const shape = (v: unknown): unknown => typeof v === 'string' ? '' : Array.isArray(v) ? v.map(shape)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)])) : v

beforeEach(() => { initDatabase(':memory:') })

describe('the Teams approval card on a de install (LANGDE1209)', () => {
  it('has the shape of the English card, German words, and the same request content', () => {
    const a = request()
    const de = renderApprovalCard(a, ENV as never, a.content_hash!, '10.12.2026, 03:00', 'n'.repeat(64), 'de')
    const en = renderApprovalCard(a, ENV as never, a.content_hash!, '10.12.2026, 03:00', 'n'.repeat(64), 'en')
    expect(shape(de)).toEqual(shape(en))
    const text = strings(de).join('\n')
    for (const s of ['Freigabe nötig: E-Mail-Versand', 'Anfragender Agent', 'E-Mail-Text', 'Freigeben', 'Ablehnen', 'Anker (sha256)']) expect(text).toContain(s)
    for (const s of ['kunde@example.com', 'kopie@example.com', 'blind@example.com', 'Betreff: Angebot']) expect(text).toContain(s)
    expect(text).not.toMatch(HU)
    expect(text).not.toMatch(EN)
  })
  it('every result card is German, never the English or the Hungarian one', () => {
    const kinds: ResultKind[] = ['approved', 'rejected', 'expired', 'already', 'changed', 'notAccepted', 'unavailable']
    for (const k of kinds) {
      const de = strings(renderResultCard(k, 'de', '10.12., 03:00', 'appr-1', 'email_send')).join('\n')
      const en = strings(renderResultCard(k, 'en', '10.12., 03:00', 'appr-1', 'email_send')).join('\n')
      expect(de, k).not.toBe(en)
      expect(de, k).not.toMatch(HU)
      expect(de, k).not.toMatch(/Approved|Rejected|Expired|already been decided|cannot be decided|could not be accepted/)
    }
    expect(strings(renderResultCard('approved', 'de', '03:00', 'appr-1', 'email_send')).join('\n')).toContain('Freigegeben (03:00).')
  })
  it('postApprovalCard sends the German fallback text and keeps de on the card row', async () => {
    const a = request()
    const sent: Array<{ text: string }> = []
    const deps: TeamsCardDeps = {
      setting: (k) => ({ APPROVAL_TEAMS_CARDS: 'on', TEAMS_OWNER_AAD_OBJECT_ID: OWNER } as Record<string, string>)[k] ?? '',
      creds: () => CREDS,
      stateDir: () => '/nowhere',
      resolveTarget: () => ({ conversationId: 'a:1owner' }),
      send: (async (_c: TeamsCreds, _d: string, _t: string, text: string) => { sent.push({ text }); return { status: 201, messageId: 'act-1' } }) as unknown as TeamsCardDeps['send'],
      alert: () => {},
      verifier: () => async () => ({ ok: true, claims: {} }),
    }
    const route = teamsCardRoute(a, deps)
    expect(route.ok).toBe(true)
    if (!route.ok) return
    expect(await postApprovalCard(a, route, '10.12.2026, 03:00', 'de', deps)).toBe(true)
    expect(sent[0].text).toContain('Freigabe nötig: E-Mail-Versand')
    expect(getApprovalTeamsCard(a.id)?.lang).toBe('de')
  })
})
