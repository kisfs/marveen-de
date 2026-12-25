// LANGDECMD1221: the /status block titles and row labels in the install's command language (command-lang.ts), keyed
// by the Hungarian one. A leaf module: routes/operator.ts maps a served label back to the Hungarian key here, without
// importing the collectors.
import { commandLang, type CommandLang } from './command-lang.js'

/** Block titles and row labels, keyed by the Hungarian one (operator.ts maps a served label back to it). */
export const STATUS_LABEL: Readonly<Record<string, { en: string; de: string }>> = {
  'MARVEEN': { en: 'MARVEEN', de: 'MARVEEN' },
  'KERET': { en: 'QUOTA', de: 'KONTINGENT' },
  'ÜTEMEZŐ (24 óra)': { en: 'SCHEDULER (24 h)', de: 'ZEITPLÄNE (24 Std.)' },
  'CSATORNA': { en: 'CHANNEL', de: 'KANAL' },
  'RENDSZER': { en: 'SYSTEM', de: 'SYSTEM' },
  'Verzió': { en: 'Version', de: 'Version' },
  'Fő session': { en: 'Main session', de: 'Hauptsitzung' },
  'Dashboard': { en: 'Dashboard', de: 'Dashboard' },
  'Modell': { en: 'Model', de: 'Modell' },
  'Fallback': { en: 'Fallback', de: 'Fallback' },
  'Auth': { en: 'Auth', de: 'Anmeldung' },
  'Kontextus': { en: 'Context', de: 'Kontext' },
  'Cache': { en: 'Cache', de: 'Cache' },
  '5 órás': { en: '5-hour', de: '5 Stunden' },
  'Heti': { en: 'Weekly', de: 'Woche' },
  'Előfizetés': { en: 'Subscription', de: 'Abo' },
  'Körök': { en: 'Runs', de: 'Läufe' },
  'Következő': { en: 'Next run', de: 'Nächster Lauf' },
  'Kapcsolat': { en: 'Connection', de: 'Verbindung' },
  'Párosítás': { en: 'Pairing', de: 'Kopplung' },
  'Chat-parancsok': { en: 'Chat commands', de: 'Chat-Befehle' },
  'Forgalom': { en: 'Traffic', de: 'Nachrichten' },
  'Telegram plugin-patch': { en: 'Telegram plugin patch', de: 'Telegram-Plugin-Patch' },
  'Discord plugin-patch': { en: 'Discord plugin patch', de: 'Discord-Plugin-Patch' },
  'Hiba-napló (24 óra)': { en: 'Error log (24 h)', de: 'Fehlerprotokoll (24 Std.)' },
  'Claude Code': { en: 'Claude Code', de: 'Claude Code' },
  'Tárhely': { en: 'Storage', de: 'Speicher' },
  'Anthropic': { en: 'Anthropic', de: 'Anthropic' },
}

/** A block title or row label in `lang`; one that is not in the table stays as it is. */
export function statusLabel(hu: string, lang: CommandLang = commandLang()): string {
  return lang === 'hu' ? hu : (STATUS_LABEL[hu]?.[lang] ?? hu)
}

/** The Hungarian title or label for one served in any language (the operator page keys on the Hungarian one). */
export function huStatusLabel(label: string): string {
  if (Object.hasOwn(STATUS_LABEL, label)) return label
  for (const [hu, t] of Object.entries(STATUS_LABEL)) if (t.de === label || t.en === label) return hu
  return label
}
