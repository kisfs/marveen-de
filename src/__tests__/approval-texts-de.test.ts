// LANGDE1209: the owner's approval texts in German. A German install keeps AGENT_TEXT_LANG=de (persona-template.sh
// agent_text_lang_decide); every reader of the key still serves it as en (textLangOf), and only approvalTextLang() gives
// de, because OWNER_TEXT is the one table that has a German twin. The decide lines name the English words that decide
// on a de post (replyWord), never German ones: whether "ja"/"nein" may decide is the owner's security decision (C2).
import { describe, it, expect } from 'vitest'
import { buildOwnerApprovalText, buildOwnerChatApprovedText, approvalsPageUrl } from '../web/routes/approvals.js'
import { reactionText, dashboardOnlyLine, decisionFeedback } from '../web/approval-slack-route.js'
import { announceSlackTargetChange } from '../notify.js'
import { describeCall } from '../web/routes/review-action.js'
import { OWNER_TEXT, formatExpiry, formatMoment, formatDecisionTime, huOrEn, approvalLangOf } from '../web/approval-texts.js'
import { replyWord } from '../approval-slack.js'
import { approvalTextLang, agentTextLang, agentTextLangSetting, ownerTextLang } from '../web/agent-text-lang.js'
import { APP_TZ } from '../config.js'
import type { Approval } from '../db.js'

const A = {
  id: 'test-id-1234', agent_id: 'samu', category: 'skill_patch', action_description: 'Update a skill', action_payload: null,
  status: 'pending', timeout_at: 1787303600, telegram_message_id: null, requested_at: 1787300000,
} as unknown as Approval
const NOW = new Date(1787300000000)
const deExpiry = (s: number) => new Date(s * 1000).toLocaleString('de-DE', { timeZone: APP_TZ, dateStyle: 'medium', timeStyle: 'short' })
const env = (v?: string) => (): Record<string, string> => (v === undefined ? {} : { AGENT_TEXT_LANG: v })
const HU_MARKERS = ['Lejárat', 'nincs', 'Döntés', 'Jóváhagyás', 'FIGYELEM', 'mehet', 'elutasítom']

describe('LANGDE1209: where de comes from', () => {
  it('approvalTextLang gives de only for the exact key de; every other reader serves de as en', () => {
    expect(approvalTextLang(env('de'))).toBe('de')
    expect(agentTextLangSetting(env('de'))).toBe('en')
    expect(agentTextLang(env('de'), () => false)).toBe('en')
    for (const [v, want] of [['en', 'en'], ['fr', 'en'], ['hu', 'hu'], ['DE', 'hu'], ['deu', 'hu'], ['', 'hu'], [undefined, 'hu']] as const) {
      expect(approvalTextLang(env(v)), String(v)).toBe(want)
    }
  })

  it('ownerTextLang (the quota notice): de for the key de, otherwise exactly agentTextLang', () => {
    expect(ownerTextLang(env('de'), () => false)).toBe('de')
    for (const v of ['en', 'hu', 'fr', 'DE', '', undefined]) {
      for (const r of [true, false]) expect(ownerTextLang(env(v), () => r), `${v} ${r}`).toBe(agentTextLang(env(v), () => r))
    }
  })

  it('a stored post language: en and de as stored, anything else (NULL: every older row) hu', () => {
    expect(approvalLangOf('de')).toBe('de')
    expect(approvalLangOf('en')).toBe('en')
    for (const v of [null, undefined, '', 'hu', 'fr', 'DE']) expect(approvalLangOf(v), String(v)).toBe('hu')
  })

  it('a text without a German table: Hungarian for hu, English for en and de', () => {
    expect(huOrEn('hu')).toBe('hu')
    expect(huOrEn('en')).toBe('en')
    expect(huOrEn('de')).toBe('en')
  })
})

describe('LANGDE1209: the German table', () => {
  it('has every key of the English one, with the same arity', () => {
    const shape = (o: Record<string, unknown>): string[] => Object.entries(o).flatMap(([k, v]) =>
      typeof v === 'function' ? [`${k}/${v.length}`] : typeof v === 'object' && v !== null ? shape(v as Record<string, unknown>).map((s) => `${k}.${s}`) : [k])
    expect(shape(OWNER_TEXT.de).sort()).toEqual(shape(OWNER_TEXT.en).sort())
  })

  it('has no Hungarian in it, and names no Hungarian decide word', () => {
    const all = JSON.stringify(OWNER_TEXT.de) + Object.values(OWNER_TEXT.de).filter((v) => typeof v === 'function')
      .map((f) => (f as (...a: string[]) => string)('X', 'Y', 'Z')).join('\n')
    for (const hu of HU_MARKERS) expect(all, hu).not.toContain(hu)
    expect(OWNER_TEXT.de.decideLine.reply).toContain('approve oder go')
    expect(OWNER_TEXT.de.decideLine.reply).toContain('reject oder no')
    expect(OWNER_TEXT.de.decideLine.reply).not.toMatch(/\bja\b|\bnein\b/)
  })
})

describe('LANGDE1209: the owner texts on a de install', () => {
  it('the owner request, with and without an expiry', () => {
    expect(buildOwnerApprovalText(A, 'de')).toBe(
      `[FREIGABE NÖTIG] samu | skill_patch\nUpdate a skill\nLäuft ab: ${deExpiry(1787303600)}\nEntscheiden: Dashboard -> Freigaben (ID: test-id-1234)\n${approvalsPageUrl()}`)
    expect(buildOwnerApprovalText({ ...A, timeout_at: null }, 'de')).toContain('\nLäuft ab: keine\n')
  })

  it('the informative variant', () => {
    const t = buildOwnerChatApprovedText(A, 4711, 'de')
    expect(t).toContain('[IM CHAT FREIGEGEBEN]')
    expect(t).toContain('Freigegeben durch: deine Chat-Nachricht (Nachrichten-ID: 4711)')
    expect(t).toContain('Du musst nichts weiter tun, das ist nur zur Info.')
  })

  it('the Slack prompt and its feedback', () => {
    const t = reactionText(A, 'Update a skill', 'X', 'https://d/approvals', { reaction: true, reply: true }, 'de')
    expect(t).toContain(OWNER_TEXT.de.decideLine.both)
    expect(t).toContain('Oder im Dashboard: https://d/approvals (ID: test-id-1234)')
    expect(dashboardOnlyLine('r', 'de')).toBe(OWNER_TEXT.de.dashboardOnly('r'))
    expect(decisionFeedback({ kind: 'approved', userId: 'U' }, true, '12:00', '', 'de')).toBe('Freigegeben (12:00, Slack-Reaktion).')
  })

  it('a German owner alert, the moment in de-DE', async () => {
    let sent = ''
    const send = (async (_t: string, text: string) => { sent = text; return { ok: true } }) as never
    expect((await announceSlackTargetChange('C1', 'C2', { send, now: NOW, lang: 'de' })).sent).toBe(true)
    const when = NOW.toLocaleString('de-DE', { timeZone: APP_TZ, dateStyle: 'medium', timeStyle: 'medium' })
    expect(sent).toBe(`[WARNUNG] Der Slack-Empfänger (Kanal oder Person) für deine Benachrichtigungen und Freigabe-Anfragen wurde geändert: C1 -> C2 (${when}).\nNeue Anfragen kommen ab jetzt nicht mehr in diesem Chat an.\nWenn du das nicht geändert hast, stell es unter Dashboard -> Einstellungen -> NOTIFY_SLACK_TARGET wieder zurück und sag Bescheid.`)
  })

  it('the date helpers in de-DE; hu and en exactly as before', () => {
    expect(formatExpiry(null, 'de')).toBe('keine')
    expect(formatExpiry(1787303600, 'de')).toBe(deExpiry(1787303600))
    expect(formatMoment(NOW, 'de')).toBe(NOW.toLocaleString('de-DE', { timeZone: APP_TZ, dateStyle: 'medium', timeStyle: 'medium' }))
    expect(formatDecisionTime(NOW, 'de')).toBe(NOW.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: APP_TZ }))
    expect(formatExpiry(null, 'hu')).toBe('nincs')
    expect(formatExpiry(null, 'en')).toBe('none')
    expect(formatExpiry(1787303600, 'hu')).toBe(new Date(1787303600 * 1000).toLocaleString('hu-HU', { timeZone: APP_TZ }))
    expect(formatDecisionTime(NOW, 'en')).toBe(NOW.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: APP_TZ }))
    expect(formatDecisionTime(NOW, 'hu')).toBe(NOW.toLocaleTimeString('hu-HU', { hour: '2-digit', minute: '2-digit', timeZone: APP_TZ }))
  })

  it('a text without a German table is English on de, never Hungarian (the second-reviewer description)', () => {
    expect(describeCall('samu', 'Bash', 'r', '{}', 'de')).toBe(describeCall('samu', 'Bash', 'r', '{}', 'en'))
  })
})

describe('LANGDE1209: the words that decide on a de post are the English post\'s, no new one', () => {
  it('approve/go and reject/no decide; the Hungarian words decide as on every post; ja/nein do not', () => {
    for (const w of ['approve', 'go', 'Approve.', 'mehet', 'jóváhagyom']) expect(replyWord(w, 'de'), w).toBe('approved')
    for (const w of ['reject', 'no', 'nem', 'elutasítom']) expect(replyWord(w, 'de'), w).toBe('rejected')
    for (const w of ['ja', 'nein', 'freigeben', 'ablehnen', 'ok']) expect(replyWord(w, 'de'), w).toBeNull()
  })

  it('hu and en unchanged: the English words decide only on en (and now de), never on hu', () => {
    expect(replyWord('approve', 'hu')).toBeNull()
    expect(replyWord('approve', 'en')).toBe('approved')
    expect(replyWord('mehet', 'hu')).toBe('approved')
  })
})
