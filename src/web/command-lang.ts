// LANGDECMD1221: the language of the owner's slash-command replies (/help, /status, /board, /model, /topic, the
// custom commands) and of the few owner-facing Telegram texts in telegram.ts. de ONLY when the install's key is
// exactly AGENT_TEXT_LANG=de (the German edition); every other install keeps the Hungarian text byte for byte, as
// before this table existed. The English text is the source the German was written from; it is kept next to both,
// but no install is switched to it here (an English install's replies were Hungarian before, and still are).
// Read at call time, like the other AGENT_TEXT_LANG readers (src/web/agent-text-lang.ts).
import { readEnvFile } from '../env.js'

export type CommandLang = 'hu' | 'en' | 'de'

/** One text in the three languages: the Hungarian original, the English source, the German. */
export type Tri<T = string> = { hu: T; en: T; de: T }

export function commandLang(read: (keys: string[]) => Record<string, string> = readEnvFile): CommandLang {
  try {
    return read(['AGENT_TEXT_LANG']).AGENT_TEXT_LANG === 'de' ? 'de' : 'hu'
  } catch {
    return 'hu'
  }
}

/** The text for `lang`. */
export function tr<T>(t: Tri<T>, lang: CommandLang = commandLang()): T {
  return t[lang]
}
