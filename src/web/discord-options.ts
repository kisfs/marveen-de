// /options (owner request 2026-11-15): the Discord channel's switches, their current values and where each is set.
// Read-only, Discord-only. Two sources:
//   1. the Discord plugin's access.json (its state dir), set in the terminal with /discord:access;
//   2. Marveen's Discord overlay settings (config registry, effective value), set on the dashboard.
// No ids of people or roles (counts only), never a token. A channel id is shown: it names the channel.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { channelStateDir } from '../channel-provider.js'
import { getEffectiveSettingSource, type SettingSource } from '../settings-store.js'
import { isSettingValueOn } from '../setting-flag.js'
import { commandLang, type CommandLang, type Tri } from './command-lang.js'

// LANGDECMD1221: the owner-facing texts of /options. Keys, field names and values (dmPolicy, pairing, history ...) stay.
export const OPTIONS_TEXT = {
  dflt: { hu: 'alap', en: 'default', de: 'Standard' },
  none: { hu: 'nincs', en: 'none', de: 'keine' },
  patterns: { hu: (n: number) => `${n} minta`, en: (n: number) => `${n} pattern${n === 1 ? '' : 's'}`, de: (n: number) => `${n} Muster` },
  unknownKey: { hu: 'ez a verzió még nem ismeri', en: 'this version does not know it yet', de: 'in dieser Version noch unbekannt' },
  on: { hu: 'be', en: 'on', de: 'an' },
  off: { hu: 'ki', en: 'off', de: 'aus' },
  badJson: { hu: 'hibás JSON: a csatorna-indítás figyelmen kívül hagyja', en: 'invalid JSON: the channel start ignores it', de: 'ungültiges JSON: Beim Start des Kanals wird es ignoriert' },
  notObject: { hu: 'nem JSON-objektum: a csatorna-indítás figyelmen kívül hagyja', en: 'not a JSON object: the channel start ignores it', de: 'kein JSON-Objekt: Beim Start des Kanals wird es ignoriert' },
  dropped: {
    hu: (n: number) => `${n} tétel hibás vagy üres: a plugin figyelmen kívül hagyja`,
    en: (n: number) => `${n} ${n === 1 ? 'entry is' : 'entries are'} invalid or empty: the plugin ignores ${n === 1 ? 'it' : 'them'}`,
    de: (n: number) => `${n} ${n === 1 ? 'Eintrag ist' : 'Einträge sind'} ungültig oder leer: Das Plugin ignoriert ${n === 1 ? 'ihn' : 'sie'}`,
  },
  title: { hu: 'Discord-kapcsolók', en: 'Discord switches', de: 'Discord-Schalter' },
  pluginHead: {
    hu: 'Discord plugin (access.json) · állítás: terminál, /discord:access set <kulcs> <érték>',
    en: 'Discord plugin (access.json) · set in the terminal: /discord:access set <key> <value>',
    de: 'Discord-Plugin (access.json) · im Terminal einstellbar mit: /discord:access set <Schlüssel> <Wert>',
  },
  noAccess: {
    hu: 'nincs access.json (a Discord csatorna nincs beállítva ezen a telepítésen)',
    en: 'no access.json (the Discord channel is not set up on this install)',
    de: 'keine access.json (der Discord-Kanal ist auf dieser Installation nicht eingerichtet)',
  },
  accessUnreadable: { hu: 'az access.json nem olvasható (hibás JSON)', en: 'access.json cannot be read (invalid JSON)', de: 'access.json ist nicht lesbar (ungültiges JSON)' },
  channels: { hu: (n: number) => `csatornák: ${n}`, en: (n: number) => `channels: ${n}`, de: (n: number) => `Kanäle: ${n}` },
  mentionNo: { hu: 'nem', en: 'no', de: 'nein' },
  mentionYes: { hu: 'igen', en: 'yes', de: 'ja' },
  channelLine: {
    hu: (ch: string, rm: string, n: number) => `  · ${ch}: megszólítás kell ${rm}, allowFrom ${n} fő`,
    en: (ch: string, rm: string, n: number) => `  · ${ch}: mention required ${rm}, allowFrom ${n} ${n === 1 ? 'person' : 'people'}`,
    de: (ch: string, rm: string, n: number) => `  · ${ch}: Erwähnung nötig ${rm}, allowFrom ${n} ${n === 1 ? 'Person' : 'Personen'}`,
  },
  extHead: {
    hu: 'Marveen-bővítés · állítás: dashboard, Beállítások, Csatornák',
    en: 'Marveen extension · set on the dashboard: Settings, Channels',
    de: 'Marveen-Erweiterung · im Dashboard einstellbar: Einstellungen -> Kanäle',
  },
  set: { hu: 'beállítva', en: 'set', de: 'eingestellt' },
  unset: { hu: 'nincs beállítva', en: 'not set', de: 'nicht eingestellt' },
  policyChannels: { hu: (n: number) => `${n} csatorna`, en: (n: number) => `${n} channel${n === 1 ? '' : 's'}`, de: (n: number) => `${n} ${n === 1 ? 'Kanal' : 'Kanäle'}` },
} satisfies Record<string, Tri<unknown>>

// The plugin's own defaults when a field is missing (vendor/discord-plugin/0.0.4/upstream/server.ts).
export const ACCESS_DEFAULTS = { dmPolicy: 'pairing', replyToMode: 'first', textChunkLimit: 2000, chunkMode: 'length' } as const

export type AccessRead = { state: 'ok'; access: Record<string, unknown> } | { state: 'missing' } | { state: 'unreadable' }
export type SettingRead = { value: string; source: SettingSource } | null // null: this version does not know the key

export interface OptionsDeps {
  readAccess: () => AccessRead
  setting: (key: string) => SettingRead
}

export function readDiscordAccess(dir: string = channelStateDir('discord')): AccessRead {
  const f = join(dir, 'access.json')
  if (!existsSync(f)) return { state: 'missing' }
  try {
    const v = JSON.parse(readFileSync(f, 'utf-8')) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? { state: 'ok', access: v as Record<string, unknown> } : { state: 'unreadable' }
  } catch {
    return { state: 'unreadable' }
  }
}

function effectiveSetting(key: string): SettingRead {
  try {
    const r = getEffectiveSettingSource(key)
    return { value: String(r.value), source: r.source }
  } catch {
    return null
  }
}

export const defaultOptionsDeps: OptionsDeps = { readAccess: () => readDiscordAccess(), setting: effectiveSetting }

const count = (v: unknown): number => (Array.isArray(v) ? v.length : 0)
const oneLine = (v: string, max = 60) => {
  const flat = v.replace(/[\r\n]+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function accessField(a: Record<string, unknown>, key: keyof typeof ACCESS_DEFAULTS | 'ackReaction' | 'mentionPatterns', lang: CommandLang): string {
  const T = OPTIONS_TEXT
  const v = a[key]
  const noneDefault = `${T.none[lang]} (${T.dflt[lang]})`
  if (key === 'ackReaction') return typeof v === 'string' && v ? v : noneDefault
  if (key === 'mentionPatterns') return Array.isArray(v) && v.length > 0 ? T.patterns[lang](v.length) : noneDefault
  const def = ACCESS_DEFAULTS[key]
  return v === undefined || v === null || v === '' ? `${def} (${T.dflt[lang]})` : oneLine(String(v))
}

function settingLine(key: string, r: SettingRead, render: (v: string) => string, lang: CommandLang): string {
  if (r === null) return `${key}: ${OPTIONS_TEXT.unknownKey[lang]}`
  return `${key}: ${render(r.value)}${r.source === 'default' ? ` (${OPTIONS_TEXT.dflt[lang]})` : ''}`
}

// As the patcher reads the switch (scripts/patch-telegram-plugin.py is_on, the settings store's flag reading):
// 1/true/yes/on is on, anything else off ("igen" included).
function onOff(v: string, lang: CommandLang): string {
  return isSettingValueOn(v) ? OPTIONS_TEXT.on[lang] : OPTIONS_TEXT.off[lang]
}

// The overlay's id shape (marveen-ext.ts SNOWFLAKE_ID).
const SNOWFLAKE_ID = /^[0-9]{15,20}$/

// What the overlay's parseChannelPolicy keeps (marveen-ext.ts): a channel id with an object that has a valid role or
// a literal true switch; only valid role ids count. The rest is dropped by the plugin, so it is counted apart.
function channelPolicyLines(raw: string, lang: CommandLang): { lines: string[]; kept: number } {
  const T = OPTIONS_TEXT
  const t = raw.trim()
  if (!t) return { lines: [], kept: 0 }
  let o: unknown
  try { o = JSON.parse(t) } catch { return { lines: [`  · ${T.badJson[lang]}`], kept: 0 } }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { lines: [`  · ${T.notObject[lang]}`], kept: 0 }
  const lines: string[] = []
  let dropped = 0
  for (const [ch, p] of Object.entries(o as Record<string, unknown>)) {
    const v = p && typeof p === 'object' && !Array.isArray(p) ? p as Record<string, unknown> : null
    const roles = v && Array.isArray(v.allowRoles) ? v.allowRoles.filter(r => typeof r === 'string' && SNOWFLAKE_ID.test(r)).length : 0
    const yes = (k: string) => v?.[k] === true
    if (!SNOWFLAKE_ID.test(ch) || !v || (roles === 0 && !yes('history') && !yes('autoThread'))) { dropped++; continue }
    const io = (k: string) => (yes(k) ? T.on[lang] : T.off[lang])
    lines.push(`  · ${oneLine(ch, 25)}: history ${io('history')}, autoThread ${io('autoThread')}, allowRoles ${roles}`)
  }
  const kept = lines.length
  if (dropped > 0) lines.push(`  · ${T.dropped[lang](dropped)}`)
  return { lines, kept }
}

export function discordOptionsText(deps: OptionsDeps = defaultOptionsDeps, lang: CommandLang = commandLang()): string {
  const T = OPTIONS_TEXT
  const out: string[] = [T.title[lang], '', T.pluginHead[lang]]
  const a = deps.readAccess()
  if (a.state === 'missing') out.push(T.noAccess[lang])
  else if (a.state === 'unreadable') out.push(T.accessUnreadable[lang])
  else {
    const acc = a.access
    for (const k of ['dmPolicy', 'ackReaction', 'replyToMode', 'textChunkLimit', 'chunkMode', 'mentionPatterns'] as const) out.push(`${k}: ${accessField(acc, k, lang)}`)
    const groups = acc.groups && typeof acc.groups === 'object' && !Array.isArray(acc.groups) ? Object.entries(acc.groups as Record<string, Record<string, unknown>>) : []
    out.push(T.channels[lang](groups.length))
    for (const [ch, g] of groups) {
      const rm = g?.requireMention === false ? T.mentionNo[lang] : `${T.mentionYes[lang]}${g?.requireMention === undefined ? ` (${T.dflt[lang]})` : ''}`
      out.push(T.channelLine[lang](oneLine(ch, 25), rm, count(g?.allowFrom)))
    }
  }
  const io = (v: string) => onOff(v, lang)
  out.push('', T.extHead[lang])
  out.push(settingLine('DISCORD_PLUGIN_EXT', deps.setting('DISCORD_PLUGIN_EXT'), io, lang))
  out.push(settingLine('DISCORD_OWNER_USER_ID', deps.setting('DISCORD_OWNER_USER_ID'), v => (v.trim() ? T.set[lang] : T.unset[lang]), lang))
  out.push(settingLine('DISCORD_BACKFILL', deps.setting('DISCORD_BACKFILL'), io, lang))
  out.push(settingLine('DISCORD_ADMIN_ACTIONS', deps.setting('DISCORD_ADMIN_ACTIONS'), v => (v.trim() ? oneLine(v) : T.none[lang]), lang))
  const policy = deps.setting('DISCORD_CHANNEL_POLICY')
  if (policy === null) out.push(`DISCORD_CHANNEL_POLICY: ${T.unknownKey[lang]}`)
  else {
    const { lines, kept } = channelPolicyLines(policy.value, lang)
    out.push(`DISCORD_CHANNEL_POLICY: ${lines.length === 0 ? `${T.none[lang]} (${T.dflt[lang]})` : T.policyChannels[lang](kept)}`)
    out.push(...lines)
  }
  return out.join('\n')
}
