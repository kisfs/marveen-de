// `/topic`, `/topic new <name>` and `/topic remove <name>`: the owner names the
// topics of the main chat, so a scheduled task can be sent into one
// (telegram-topics.ts).
//
// Registered only while TELEGRAM_TOPICS_ENABLED is on (the switch needs a
// restart, like the plugin patch it belongs to), so with the switch off /help,
// the Telegram command menu and dispatch are exactly what they were. The
// hook's dashboard-down list (BUILTIN_NAMES in marveen-commands.py) leaves
// `topic` out for the same reason: with the dashboard down, `/topic` goes to
// the model like any unknown slash word.
//
// Only the bot can open a topic in a private chat when the owner keeps
// user-created topics off in BotFather, hence the write command.

import { join } from 'node:path'
import { CHANNEL_PROVIDER, CHANNEL_TOKEN } from '../config.js'
import { channelStateDir, createTelegramForumTopic, readChannelToken } from '../channel-provider.js'
import { registerCommand, type CommandContext } from './commands.js'
import { commandLang, type CommandLang } from './command-lang.js'
import {
  TELEGRAM_TOPICS_FILE,
  TOPIC_NAME_MAX,
  findTelegramTopic,
  normalizeTopicName,
  readTelegramTopics,
  removeTelegramTopic,
  saveTelegramTopic,
} from './telegram-topics.js'

// A topic is a Telegram thing: from Gromzo /topic is not a command (GSLASHCMD1222).
const TOPIC_CHANNELS = ['telegram', 'discord'] as const

export interface TopicCommandDeps {
  createTopic: (chatId: string, name: string) => Promise<number>
  topicsFile: string
}

// The bot token usually lives only in the plugin's own state .env, not in
// the install .env (channels.sh keeps it out of the shared environment), so
// fall back to it the way the other dashboard Telegram readers do. The install
// .env token wins when set; a non-Telegram provider gets no token. The state
// dir is resolved at call time, so TELEGRAM_STATE_DIR is honoured.
export function topicBotToken(provider: string = CHANNEL_PROVIDER, installToken: string = CHANNEL_TOKEN): string {
  if (provider !== 'telegram') return ''
  return installToken || (readChannelToken('telegram', join(channelStateDir('telegram'), '.env')) ?? '')
}

// LANGDECMD1221: every owner-facing text of /topic; hu is the original, en the source of de (command-lang.ts).
// The "Telegram" prefix of noToken stays in every language: failureReason shows only messages that start with it.
export const TOPIC_TEXT = {
  noToken: {
    hu: 'Telegram: a fő csatorna nem Telegram, vagy nincs bot token',
    en: 'Telegram: the main channel is not Telegram, or there is no bot token',
    de: 'Telegram: Der Hauptkanal ist nicht Telegram, oder es gibt kein Bot-Token',
  },
  configHint: {
    hu: (j: string) => `Ütemezett feladatba így kerül (task-config.json): "telegramTopic": ${j}`,
    en: (j: string) => `To send a scheduled task here (task-config.json): "telegramTopic": ${j}`,
    de: (j: string) => `So landet eine geplante Aufgabe in diesem Thema (task-config.json): "telegramTopic": ${j}`,
  },
  listEmpty: {
    hu: 'Még nincs elnevezett téma. Újat így nyitsz: /topic new <név>',
    en: 'No named topics yet. To open one: /topic new <name>',
    de: 'Noch keine benannten Themen. Ein neues legst du so an: /topic new <Name>',
  },
  listHead: { hu: 'Elnevezett témák:', en: 'Named topics:', de: 'Benannte Themen:' },
  idLabel: { hu: 'azonosító', en: 'id', de: 'ID' },
  listFoot: {
    hu: 'Új téma: /topic new <név>, elfelejtés: /topic remove <név>',
    en: 'New topic: /topic new <name>, forget one: /topic remove <name>',
    de: 'Neues Thema: /topic new <Name> · Namen vergessen (nur lokal): /topic remove <Name>',
  },
  help: {
    hu: (max: number) => [
      '/topic: az elnevezett témák listája.',
      '/topic new <név>: új témát nyit a fő chatben, és elmenti a nevét.',
      '/topic remove <név>: elfelejti a nevet (csak a helyi sort törli, a Telegram-témát nem). Kézzel törölt téma után kell, különben az ütemezett feladat a már nem létező témába küld.',
      `A név legfeljebb ${max} karakter, szóköz lehet benne. Ha már van ilyen nevű, nem nyit újat.`,
      'Egy ütemezett feladat eredményét a task-config.json "telegramTopic" mezője küldi az adott témába.',
      '',
      'Példa: /topic new Napi hírek',
    ],
    en: (max: number) => [
      '/topic: the list of named topics.',
      '/topic new <name>: opens a new topic in the main chat and saves its name.',
      '/topic remove <name>: forgets the name (it deletes only the local entry, not the Telegram topic). You need it after deleting a topic by hand, otherwise the scheduled task keeps sending into a topic that no longer exists.',
      `A name has at most ${max} characters and may contain spaces. If a topic with that name exists, no new one is opened.`,
      'The "telegramTopic" field of a task-config.json sends a scheduled task\'s result into that topic.',
      '',
      'Example: /topic new Daily news',
    ],
    de: (max: number) => [
      '/topic: Liste der benannten Themen.',
      '/topic new <Name>: legt ein neues Thema im Hauptchat an und speichert den Namen.',
      '/topic remove <Name>: vergisst den Namen. Gelöscht wird nur der lokale Eintrag, nicht das Telegram-Thema. Das brauchst du, wenn du ein Thema von Hand gelöscht hast. Sonst landet das Ergebnis einer geplanten Aufgabe weiterhin in einem Thema, das es nicht mehr gibt.',
      `Ein Name hat höchstens ${max} Zeichen und darf Leerzeichen enthalten. Gibt es den Namen schon, wird kein neues Thema angelegt.`,
      'Das Ergebnis einer geplanten Aufgabe landet in dem Thema, das im Feld "telegramTopic" ihrer task-config.json steht.',
      '',
      'Beispiel: /topic new Tägliche Nachrichten',
    ],
  },
  unknownError: { hu: 'ismeretlen hiba', en: 'unknown error', de: 'unbekannter Fehler' },
  usageNew: {
    hu: (max: number) => `Használat: /topic new <név> (legfeljebb ${max} karakter)`,
    en: (max: number) => `Usage: /topic new <name> (at most ${max} characters)`,
    de: (max: number) => `Verwendung: /topic new <Name> (höchstens ${max} Zeichen)`,
  },
  exists: {
    hu: (n: string, id: number) => `Már van ilyen téma: ${n} (azonosító: ${id}). Nem nyitottam újat.`,
    en: (n: string, id: number) => `This topic already exists: ${n} (id: ${id}). I did not open a new one.`,
    de: (n: string, id: number) => `Dieses Thema gibt es schon: ${n} (ID: ${id}). Ich habe kein neues angelegt.`,
  },
  openFailed: {
    hu: (r: string) => `Nem sikerült a témát megnyitni: ${r}. Ha időtúllépés volt, nézd meg a chatben, létrejött-e, mielőtt újra kéred.`,
    en: (r: string) => `Could not open the topic: ${r}. If it was a timeout, check in the chat whether it was created before you ask again.`,
    de: (r: string) => `Das Thema konnte nicht angelegt werden: ${r}. Bei einem Timeout schau erst im Chat nach, ob es trotzdem angelegt wurde, bevor du es noch einmal versuchst.`,
  },
  saveFailed: {
    hu: (n: string, id: number, e: string) => `A téma megnyílt (${n}, azonosító: ${id}), de a nevét nem tudtam elmenteni: ${e}.`,
    en: (n: string, id: number, e: string) => `The topic is open (${n}, id: ${id}), but I could not save its name: ${e}.`,
    de: (n: string, id: number, e: string) => `Das Thema ist angelegt (${n}, ID: ${id}), aber den Namen konnte ich nicht speichern: ${e}.`,
  },
  opened: {
    hu: (n: string, id: number) => `Kész, megnyitottam: ${n} (azonosító: ${id}).`,
    en: (n: string, id: number) => `Done, I opened it: ${n} (id: ${id}).`,
    de: (n: string, id: number) => `Thema angelegt: ${n} (ID: ${id}).`,
  },
  usageRemove: { hu: 'Használat: /topic remove <név>', en: 'Usage: /topic remove <name>', de: 'Verwendung: /topic remove <Name>' },
  removeFailed: {
    hu: (e: string) => `Nem tudtam törölni: ${e}.`,
    en: (e: string) => `Could not delete it: ${e}.`,
    de: (e: string) => `Löschen fehlgeschlagen: ${e}.`,
  },
  noSuch: {
    hu: (n: string) => `Nincs ilyen elnevezett téma: ${n}. Lásd /topic.`,
    en: (n: string) => `No named topic called ${n}. See /topic.`,
    de: (n: string) => `Kein benanntes Thema mit diesem Namen: ${n}. Siehe /topic.`,
  },
  removed: {
    hu: (n: string, id: number) => `Elfelejtettem: ${n} (azonosító: ${id}). Csak a helyi sort töröltem, a Telegram-téma megmaradt; ha azt is törölni akarod, a chatben kézzel teheted meg. Az erre a névre mutató ütemezett feladatok mostantól téma nélkül küldenek.`,
    en: (n: string, id: number) => `Forgotten: ${n} (id: ${id}). I deleted only the local entry; the Telegram topic is still there. If you want it gone too, delete it by hand in the chat. Scheduled tasks that point to this name now send without a topic.`,
    de: (n: string, id: number) => `Vergessen: ${n} (ID: ${id}). Gelöscht ist nur der lokale Eintrag, das Telegram-Thema bleibt. Willst du es auch loswerden, lösch es von Hand im Chat. Geplante Aufgaben, die auf diesen Namen verweisen, senden ihr Ergebnis ab jetzt ohne Thema.`,
  },
  descList: { hu: 'az elnevezett Telegram-témák', en: 'the named Telegram topics', de: 'die benannten Telegram-Themen' },
  usageNewKey: { hu: '/topic new <név>', en: '/topic new <name>', de: '/topic new <Name>' },
  descNew: { hu: 'új téma a fő chatben, névvel', en: 'a new named topic in the main chat', de: 'ein neues benanntes Thema im Hauptchat anlegen' },
  usageRemoveKey: { hu: '/topic remove <név>', en: '/topic remove <name>', de: '/topic remove <Name>' },
  descRemove: { hu: 'egy elnevezett téma elfelejtése (csak a helyi sor)', en: 'forget a named topic (the local entry only)', de: 'ein benanntes Thema vergessen (nur der lokale Eintrag)' },
}

const defaultDeps: TopicCommandDeps = {
  createTopic: (chatId, name) => {
    const token = topicBotToken()
    if (CHANNEL_PROVIDER !== 'telegram' || !token) {
      return Promise.reject(new Error(TOPIC_TEXT.noToken[commandLang()]))
    }
    return createTelegramForumTopic(token, chatId, name)
  },
  topicsFile: TELEGRAM_TOPICS_FILE,
}

function taskConfigHint(name: string, lang: CommandLang = commandLang()): string {
  return TOPIC_TEXT.configHint[lang](JSON.stringify(name))
}

export function topicListText(chatId: string, topicsFile: string): string {
  const stored = readTelegramTopics(topicsFile)
  const names = stored && stored.chatId === chatId ? Object.entries(stored.topics) : []
  const lang = commandLang()
  if (names.length === 0) return TOPIC_TEXT.listEmpty[lang]
  const lines = [TOPIC_TEXT.listHead[lang]]
  for (const [name, id] of names) lines.push(`- ${name} (${TOPIC_TEXT.idLabel[lang]}: ${id})`)
  lines.push('', TOPIC_TEXT.listFoot[lang])
  return lines.join('\n')
}

export function topicHelpText(): string {
  return TOPIC_TEXT.help[commandLang()](TOPIC_NAME_MAX).join('\n')
}

// A raw network error string can carry the request URL, and the Bot API URL
// carries the bot token: only our own "Telegram ..." messages are shown.
function failureReason(err: unknown): string {
  const msg = err instanceof Error ? err.message : ''
  return msg.startsWith('Telegram') ? msg : (err instanceof Error ? err.name : TOPIC_TEXT.unknownError[commandLang()])
}

export async function topicNew(ctx: CommandContext, args: string[], deps: TopicCommandDeps): Promise<void> {
  const lang = commandLang()
  const chatId = String(ctx.ownerId)
  const name = normalizeTopicName(args.slice(1).join(' '))
  if (!name) {
    await ctx.reply(TOPIC_TEXT.usageNew[lang](TOPIC_NAME_MAX))
    return
  }
  const existing = findTelegramTopic(name, chatId, deps.topicsFile)
  if (existing) {
    await ctx.reply(`${TOPIC_TEXT.exists[lang](existing.name, existing.threadId)}\n${taskConfigHint(existing.name, lang)}`)
    return
  }
  let threadId: number
  try {
    threadId = await deps.createTopic(chatId, name)
  } catch (err) {
    // No retry: a timed-out createForumTopic may still have opened the topic,
    // and a second call would open a duplicate.
    await ctx.reply(TOPIC_TEXT.openFailed[lang](failureReason(err)))
    return
  }
  try {
    saveTelegramTopic(chatId, name, threadId, deps.topicsFile)
  } catch (err) {
    await ctx.reply(TOPIC_TEXT.saveFailed[lang](name, threadId, err instanceof Error ? err.message : TOPIC_TEXT.unknownError[lang]))
    return
  }
  await ctx.reply(`${TOPIC_TEXT.opened[lang](name, threadId)}\n${taskConfigHint(name, lang)}`)
}

export async function topicRemove(ctx: CommandContext, args: string[], deps: TopicCommandDeps): Promise<void> {
  const lang = commandLang()
  const name = normalizeTopicName(args.slice(1).join(' '))
  if (!name) {
    await ctx.reply(TOPIC_TEXT.usageRemove[lang])
    return
  }
  let removed: { name: string; threadId: number } | null
  try {
    removed = removeTelegramTopic(String(ctx.ownerId), name, deps.topicsFile)
  } catch (err) {
    await ctx.reply(TOPIC_TEXT.removeFailed[lang](err instanceof Error ? err.message : TOPIC_TEXT.unknownError[lang]))
    return
  }
  if (!removed) {
    await ctx.reply(TOPIC_TEXT.noSuch[lang](name))
    return
  }
  await ctx.reply(TOPIC_TEXT.removed[lang](removed.name, removed.threadId))
}

export function registerTopicCommands(deps: TopicCommandDeps = defaultDeps): void {
  const lang = commandLang()
  registerCommand({
    name: 'topic', kind: 'read', channels: TOPIC_CHANNELS, description: TOPIC_TEXT.descList[lang], help: topicHelpText,
    run: ctx => ctx.reply(topicListText(String(ctx.ownerId), deps.topicsFile)),
  })
  registerCommand({
    name: 'topic', kind: 'write', channels: TOPIC_CHANNELS, usage: TOPIC_TEXT.usageNewKey[lang], description: TOPIC_TEXT.descNew[lang], help: topicHelpText,
    matches: args => args[0]?.toLowerCase() === 'new',
    run: (ctx, args) => topicNew(ctx, args, deps),
  })
  registerCommand({
    name: 'topic', kind: 'write', channels: TOPIC_CHANNELS, usage: TOPIC_TEXT.usageRemoveKey[lang], description: TOPIC_TEXT.descRemove[lang], help: topicHelpText,
    matches: args => args[0]?.toLowerCase() === 'remove',
    run: (ctx, args) => topicRemove(ctx, args, deps),
  })
}
