// PERSONAESC1107 (Samu 72762 (b)): the language of the text the dashboard writes into the agents' CLAUDE.md (the managed
// sections, the new sub-agent's prompt). It is decided ONCE, at the install's first render, and kept in .env as
// AGENT_TEXT_LANG=en|hu (scripts/lib/persona-template.sh agent_text_lang_decide); here it is only read, at call time.
// Without the key (every install from before this): Hungarian, so those files stay byte-for-byte as they are.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readEnvFile } from '../env.js'
import { PROJECT_ROOT } from '../config.js'

export type AgentTextLang = 'hu' | 'en'
/** LANGDE1209: the languages the owner's approval texts exist in (src/web/approval-texts.ts OWNER_TEXT). */
export type OwnerTextLang = AgentTextLang | 'de'

/**
 * LANGFALLBACKEN1209: a language value as the text tables can serve it. Hungarian ONLY for an explicit hu; any other
 * language code (two lowercase letters, e.g. de) is English, because there is no table in that language yet and a
 * reader of another language does not understand Hungarian. Anything that is not a language code ('', 'EN', 'english')
 * is not a setting at all (null), as before, so an install from before the key keeps its Hungarian byte for byte.
 */
export function textLangOf(v: unknown): AgentTextLang | null {
  if (v === 'hu' || v === 'en') return v
  return typeof v === 'string' && /^[a-z]{2}$/.test(v) ? 'en' : null
}

/** The key as served, or null when it is not set (or not a language code). Federation falls back to DASHBOARD_LANG on null. */
export function agentTextLangSetting(read: (keys: string[]) => Record<string, string> = readEnvFile): AgentTextLang | null {
  return textLangOf(read(['AGENT_TEXT_LANG']).AGENT_TEXT_LANG)
}

/**
 * APPROVALTAGEN1108 (Samu 73344, EGM review B1): the language of the owner's approval messages AND of the words that
 * decide an approval. The EXPLICIT key only: hu when AGENT_TEXT_LANG=hu or unset, en for en or another language code. Not agentTextLang()'s fallback
 * (an English heading in the main CLAUDE.md), because that file is the main agent's own, and an edit to it must not
 * widen the words that decide the owner's consent.
 */
export function approvalTextLang(read: (keys: string[]) => Record<string, string> = readEnvFile): OwnerTextLang {
  const raw = read(['AGENT_TEXT_LANG']).AGENT_TEXT_LANG
  // LANGDE1209: the owner's approval texts have a German table (approval-texts.ts OWNER_TEXT.de); nothing else does,
  // so every other reader of the key (textLangOf) still serves de as en.
  if (raw === 'de') return 'de'
  return textLangOf(raw) === 'en' ? 'en' : 'hu'
}

/**
 * An install rendered English BEFORE the key existed (from develop, after #2596): its main CLAUDE.md carries the English
 * template's heading (Samu 72862). The same rule as scripts/lib/persona-template.sh _atl_rendered_en, so the persona and
 * the managed sections agree on such an install too. A Hungarian file, or one without the heading, is not English.
 */
export function renderedEnglish(root: string = PROJECT_ROOT): boolean {
  try {
    if (!existsSync(join(root, 'templates', 'en', 'CLAUDE.md.template'))) return false
    return readFileSync(join(root, 'CLAUDE.md'), 'utf-8').split('\n').some((l) => l.replace(/\r$/, '') === '## Inter-agent communication')
  } catch {
    return false
  }
}

/** The language the agents' text is written in: the key; without it, English only for an install rendered English. */
export function agentTextLang(
  read: (keys: string[]) => Record<string, string> = readEnvFile,
  rendered: () => boolean = () => renderedEnglish(),
): AgentTextLang {
  return agentTextLangSetting(read) ?? (rendered() ? 'en' : 'hu')
}

/**
 * LANGDE1209: the language of an owner-facing notice that has a German table (the quota notice): agentTextLang(), and
 * de when the key is exactly de. hu and en exactly as agentTextLang() gives them.
 */
export function ownerTextLang(
  read: (keys: string[]) => Record<string, string> = readEnvFile,
  rendered: () => boolean = () => renderedEnglish(),
): OwnerTextLang {
  return read(['AGENT_TEXT_LANG']).AGENT_TEXT_LANG === 'de' ? 'de' : agentTextLang(read, rendered)
}

/**
 * The language of the agent-facing text that followed DASHBOARD_LANG before this key existed (the federation
 * onboarding block and capability summary, the inbox nudge): AGENT_TEXT_LANG when it is set, else DASHBOARD_LANG as
 * before, else Hungarian. One place for the four copies that each had their own resolveLang.
 */
export function agentFacingLang(dashboardLang: () => unknown, read: (keys: string[]) => Record<string, string> = readEnvFile): AgentTextLang {
  const set = agentTextLangSetting(read)
  if (set) return set
  try {
    return textLangOf(dashboardLang()) ?? 'hu'
  } catch {
    return 'hu'
  }
}

/** LANGDE5A1220: a language an agent-facing text table may hold (hu, en, and de where a German table exists). */
export type AgentFacingLang = OwnerTextLang

/**
 * LANGDE5A1220: agentFacingLang() for a text that has a German table (the wake texts, the directive envelope, the
 * inbox nudge, the federation block, the capability summary): de when the key is exactly de, as ownerTextLang() and
 * the shell readers decide it; hu and en exactly as agentFacingLang() gives them. A German DASHBOARD_LANG without the
 * key stays en, as before: de comes only from the install's key.
 */
export function agentFacingLangDe(dashboardLang: () => unknown, read: (keys: string[]) => Record<string, string> = readEnvFile): AgentFacingLang {
  return read(['AGENT_TEXT_LANG']).AGENT_TEXT_LANG === 'de' ? 'de' : agentFacingLang(dashboardLang, read)
}
