// The builtin owner commands (CMD920 3.2), read side.
//
// Every reply is measured state with its source; what cannot be measured says
// so. The writes of this list (/model, /model default, /context clear, /new,
// /clear) are registered as PLANNED here and replaced by the next release with
// the same `usage`; the nonce writes (/runs stop, /jobs on|off|run|skip,
// /approvals approve|reject|renew) stay planned (CMD920 2.).

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PROJECT_ROOT, MAIN_AGENT_ID, OWNER_NAME, APP_TZ, BOT_NAME } from '../config.js'
import {
  listApprovals,
  listKanbanCards,
  getKanbanCard,
  getKanbanComments,
  listTaskRunHistory,
  type Approval,
  type KanbanCard,
} from '../db.js'
import {
  registerCommand,
  renderHelp,
  listCommands,
  listInvalidCustomCommands,
  type CommandChannel,
  type CommandContext,
} from './commands.js'
import {
  getSystemStatus,
  formatSystemStatus,
  formatDayClock,
  formatDuration,
  formatSpan,
  formatTokens,
  configuredModelWithSource,
  statusLabel,
  huStatusLabel,
  modelsDiffer,
  notMeasurable,
  type StatusRow,
} from './system-status.js'
import { fetchAnthropicStatus } from './routes/status.js'
import { collectQueue, formatBlocks, collectRuns, formatRunsList, formatRunDetail } from './queue-view.js'
import { readActiveModelFromProjectDir, readContextTokensFromProjectDir, readLastAssistantModel } from './active-model.js'
import { configDirFor } from './main-transcript-root.js'
import { readGateConfig, readGateRunState } from './context-restart-gate-store.js'
import { getAgentRunningSince } from './agent-process.js'
import { MAIN_CHANNELS_SESSION } from './main-agent.js'
import { listScheduledTasks, type ScheduledTask } from './scheduled-tasks-io.js'
import { computeNextRun } from './cron.js'
import { getTokenSummary, getModelDistribution } from './token-usage.js'
import { registerModelWriteCommands, readModelChoices as readChoiceList, readHold, readLastSent, readEffortSent, readConfiguredEffort, withRetry, MODEL_CHOICES_FILE, MODEL_HOLD_FILE, MODEL_LAST_SENT_FILE, EFFORT_SENT_FILE, EFFORT_LEVELS, type LastSent, type HoldState, modelSupportsEffort } from './main-model.js'
import { contextClear } from './session-control.js'
import { pullFleetBrake } from './routes/fleet-freeze.js'
import { readFleetFreeze, REASON_MAX as FLEET_REASON_MAX } from './fleet-freeze.js'
import { discordOptionsText } from './discord-options.js'
import { commandLang, type CommandLang, type Tri } from './command-lang.js'

// LANGDECMD1221: every owner-facing text of the builtin commands; hu is the original, en the source of de
// (command-lang.ts). Command names, filter letters (w/p/i/t/d, me, all), card statuses (planned, waiting, ...) and
// model, effort and hold values (opus, high, 30m, keep) stay as they are: they are what the owner types or what the
// data holds.
type L = CommandLang
const B = {
  anthropicDown: { hu: 'a status.claude.com nem válaszolt', en: 'status.claude.com did not answer', de: 'status.claude.com hat nicht geantwortet' },
  modelDiffers: { hu: ' · ⚠️ eltér, l. /model', en: ' · ⚠️ differs, see /model', de: ' · ⚠️ weicht ab, siehe /model' },
  effortSent: { hu: (l: string, at: string) => `${l} (elküldve ${at})`, en: (l: string, at: string) => `${l} (sent ${at})`, de: (l: string, at: string) => `${l} (gesendet am ${at})` },
  effortUnset: { hu: 'nincs beállítva (a CLI alapértéke)', en: 'not set (the CLI default)', de: 'nicht eingestellt (Standard der CLI)' },
  effortLine: {
    hu: (v: string) => `Effort: ${v} · visszamérni nem tudjuk`,
    en: (v: string) => `Effort: ${v} · we cannot measure it back`,
    de: (v: string) => `Effort: ${v} · lässt sich nicht nachprüfen`,
  },
  runningAcked: {
    hu: (m: string, at: string) => `Most fut: ${m} (váltva ${at}, a Claude Code visszaigazolta; rajta még nem futott kör)`,
    en: (m: string, at: string) => `Running now: ${m} (switched ${at}, confirmed by Claude Code; no round has run on it yet)`,
    de: (m: string, at: string) => `Läuft jetzt: ${m} (umgestellt am ${at}, von Claude Code bestätigt; noch keine Runde damit)`,
  },
  runningNow: { hu: (v: string) => `Most fut: ${v}`, en: (v: string) => `Running now: ${v}`, de: (v: string) => `Läuft jetzt: ${v}` },
  lastRound: {
    hu: (m: string, at: string) => `${m} (utolsó kör ${at})`,
    en: (m: string, at: string) => `${m} (last round ${at})`,
    de: (m: string, at: string) => `${m} (letzte Runde ${at})`,
  },
  noAssistant: { hu: 'nincs assistant-sor a transzkriptben', en: 'no assistant line in the transcript', de: 'keine Assistant-Zeile im Transkript' },
  sentSince: {
    hu: (m: string, at: string) => `Azóta: /model ${m} elküldve ${at}, visszaigazolás nélkül; a következő kör méri`,
    en: (m: string, at: string) => `Since then: /model ${m} sent ${at}, not confirmed; the next round measures it`,
    de: (m: string, at: string) => `Seitdem: /model ${m} gesendet am ${at}, noch nicht bestätigt; die nächste Runde prüft es nach`,
  },
  differsFrom: {
    hu: (hold: boolean) => `⚠️ A futó modell eltér a ${hold ? 'tartásétól' : 'beállítottól'}.`,
    en: (hold: boolean) => `⚠️ The running model differs from the ${hold ? 'temporary one' : 'configured one'}.`,
    de: (hold: boolean) => `⚠️ Das laufende Modell weicht von der ${hold ? 'befristeten Einstellung' : 'Einstellung'} ab.`,
  },
  holdLine: {
    hu: (m: string, until: string, left: string) => `${m}, ideiglenes, ${until}-ig (még ${left})`,
    en: (m: string, until: string, left: string) => `${m}, temporary, until ${until} (${left} left)`,
    de: (m: string, until: string, left: string) => `${m}, befristet bis ${until} (noch ${left})`,
  },
  defaultTag: { hu: ' (alap)', en: ' (default)', de: ' (Standard)' },
  notAcked: {
    hu: ', a váltást a Claude Code még nem igazolta vissza',
    en: ', Claude Code has not confirmed the switch yet',
    de: ', Claude Code hat den Wechsel noch nicht bestätigt',
  },
  measureNext: { hu: ', a következő körtől mérem', en: ', I measure it from the next round', de: ', gemessen wird ab der nächsten Runde' },
  runsInstead: {
    hu: (m: string, hold: boolean, exp: string) => `⚠️ Most ${m} fut, pedig a ${hold ? 'tartás' : 'beállítás'} ${exp}. Lehetséges ok: kvóta miatti tartalék-modell vagy egy kézi váltás. A következő körtől újramérem.`,
    en: (m: string, hold: boolean, exp: string) => `⚠️ ${m} is running now, but the ${hold ? 'temporary setting' : 'setting'} is ${exp}. Possible cause: a fallback model because of the quota, or a manual switch. I measure again from the next round.`,
    de: (m: string, hold: boolean, exp: string) => `⚠️ Gerade läuft ${m}, ${hold ? 'befristet ' : ''}eingestellt ist aber ${exp}. Mögliche Ursache: ein Ersatzmodell wegen des Kontingents oder ein Wechsel von Hand. Ab der nächsten Runde messe ich neu.`,
  },
  modelHead: { hu: (l: string) => `Modell: ${l}`, en: (l: string) => `Model: ${l}`, de: (l: string) => `Modell: ${l}` },
  backTo: { hu: (m: string) => `Utána vissza: ${m}`, en: (m: string) => `Then back to: ${m}`, de: (m: string) => `Danach zurück zu: ${m}` },
  tempTag: { hu: ', ideiglenes', en: ', temporary', de: ', befristet' },
  noHold: { hu: 'Tartás: nincs', en: 'Temporary: none', de: 'Befristung: keine' },
  onlyConfigured: { hu: 'Választható: csak a beállított modell', en: 'Available: only the configured model', de: 'Zur Auswahl: nur das eingestellte Modell' },
  available: { hu: (l: string) => `Választható: ${l}`, en: (l: string) => `Available: ${l}`, de: (l: string) => `Zur Auswahl: ${l}` },
  switchEx: { hu: (m: string) => `Váltás: /model ${m} 30m`, en: (m: string) => `Switch: /model ${m} 30m`, de: (m: string) => `Wechseln: /model ${m} 30m` },
  backNow: { hu: 'vissza most: /model default', en: 'back now: /model default', de: 'Sofort zurück: /model default' },
  helpHint: { hu: 'súgó: /model ?', en: 'help: /model ?', de: 'Hilfe: /model ?' },
  modelHelp: {
    hu: (names: string, efforts: string, a: string, e: string) => [
      '/model: melyik modell fut, és váltás',
      '',
      '/model            mi fut most, meddig',
      '/model details    technikai részletek',
      '/model default    vissza az alapra, most',
      '',
      'Váltás: /model <modell> [<effort>] [<idő>|keep]',
      `  modell: ${names || 'csak a beállított'}`,
      `  effort: ${efforts}`,
      '  idő: 30m, 2h (alap: 2 óra) · keep = tartósan',
      '',
      'Példák:',
      `  /model ${a} 30m`.padEnd(24) + 'fél órára, utána vissza',
      `  /model ${e} high 2h`.padEnd(24) + 'magas efforttal, 2 órára',
      '  /model high 1h'.padEnd(24) + 'csak az effort, 1 órára',
      `  /model ${a} keep`.padEnd(24) + 'tartósan, újraindulás után is',
    ],
    en: (names: string, efforts: string, a: string, e: string) => [
      '/model: which model runs, and switching',
      '',
      '/model            what runs now, and until when',
      '/model details    technical details',
      '/model default    back to the default, now',
      '',
      'Switch: /model <model> [<effort>] [<time>|keep]',
      `  model: ${names || 'only the configured one'}`,
      `  effort: ${efforts}`,
      '  time: 30m, 2h (default: 2 hours) · keep = for good',
      '',
      'Examples:',
      `  /model ${a} 30m`.padEnd(24) + 'for half an hour, then back',
      `  /model ${e} high 2h`.padEnd(24) + 'with high effort, for 2 hours',
      '  /model high 1h'.padEnd(24) + 'only the effort, for 1 hour',
      `  /model ${a} keep`.padEnd(24) + 'for good, also after a restart',
    ],
    de: (names: string, efforts: string, a: string, e: string) => [
      '/model: welches Modell läuft und wie du wechselst',
      '',
      '/model            was gerade läuft und bis wann',
      '/model details    technische Details',
      '/model default    sofort zurück zum Standard',
      '',
      'Wechseln: /model <Modell> [<Effort>] [<Dauer>|keep]',
      `  Modell: ${names || 'nur das eingestellte'}`,
      `  Effort: ${efforts}`,
      '  Dauer: 30m, 2h (Standard: 2 Stunden) · keep = dauerhaft',
      '',
      'Beispiele:',
      `  /model ${a} 30m`.padEnd(24) + 'eine halbe Stunde, dann zurück',
      `  /model ${e} high 2h`.padEnd(24) + 'mit hohem Effort, 2 Stunden',
      '  /model high 1h'.padEnd(24) + 'nur der Effort, 1 Stunde',
      `  /model ${a} keep`.padEnd(24) + 'dauerhaft, auch nach einem Neustart',
    ],
  },
  noEffort: { hu: (l: string) => ` (nincs: ${l})`, en: (l: string) => ` (not for: ${l})`, de: (l: string) => ` (nicht bei: ${l})` },
  configured: { hu: (m: string, s: string) => `Beállítva: ${m} (${s})`, en: (m: string, s: string) => `Configured: ${m} (${s})`, de: (m: string, s: string) => `Eingestellt: ${m} (${s})` },
  holdUnreadable: {
    hu: (e: string) => `a main-model-hold.json olvashatatlan: ${e}`,
    en: (e: string) => `main-model-hold.json cannot be read: ${e}`,
    de: (e: string) => `main-model-hold.json ist nicht lesbar: ${e}`,
  },
  holdUntil: {
    hu: (at: string) => ` eddig: ${at}, utána vissza: `,
    en: (at: string) => ` until: ${at}, then back to: `,
    de: (at: string) => ` bis: ${at}, danach zurück zu: `,
  },
  effortNoDefault: { hu: 'effort: nincs alapérték, kézi', en: 'effort: no default, manual', de: 'effort: kein Standardwert, nur von Hand' },
  notMeasuredBack: { hu: ' (a váltás még nincs visszamérve)', en: ' (the switch is not measured back yet)', de: ' (der Wechsel ist noch nicht nachgemessen)' },
  none: { hu: 'nincs', en: 'none', de: 'keine' },
  holdRow: { hu: (v: string) => `Tartás: ${v}`, en: (v: string) => `Temporary: ${v}`, de: (v: string) => `Befristung: ${v}` },
  choicesMissing: {
    hu: (m: string) => `csak a konfigurált modell (${m}); a store/model-choices.json hiányzik`,
    en: (m: string) => `only the configured model (${m}); store/model-choices.json is missing`,
    de: (m: string) => `nur das eingestellte Modell (${m}); store/model-choices.json fehlt`,
  },
  choicesUnreadable: {
    hu: (e: string) => `a model-choices.json olvashatatlan: ${e}`,
    en: (e: string) => `model-choices.json cannot be read: ${e}`,
    de: (e: string) => `model-choices.json ist nicht lesbar: ${e}`,
  },
  ctxSize: { hu: (v: string) => `Kontextus: ${v}`, en: (v: string) => `Context: ${v}`, de: (v: string) => `Kontext: ${v}` },
  noUsage: { hu: 'nincs usage a transzkriptben', en: 'no usage in the transcript', de: 'keine Usage-Daten im Transkript' },
  clearThreshold: { hu: (v: string) => `/clear küszöb: ${v}`, en: (v: string) => `/clear threshold: ${v}`, de: (v: string) => `/clear-Schwelle: ${v}` },
  gateOff: { hu: 'a gate ki van kapcsolva', en: 'the gate is off', de: 'ausgeschaltet' },
  sessionAge: { hu: (v: string) => `Session kora: ${v}`, en: (v: string) => `Session started: ${v}`, de: (v: string) => `Sitzung gestartet: ${v}` },
  noTmux: { hu: 'a tmux session nem található', en: 'the tmux session was not found', de: 'die tmux-Sitzung wurde nicht gefunden' },
  lastClear: { hu: (v: string) => `Utolsó ürítés: ${v}`, en: (v: string) => `Last clear: ${v}`, de: (v: string) => `Zuletzt geleert: ${v}` },
  notRecorded: { hu: 'nincs feljegyezve', en: 'not recorded', de: 'nicht erfasst' },
  badCron: { hu: 'érvénytelen cron', en: 'invalid cron', de: 'ungültiger Cron-Ausdruck' },
  neverRan: { hu: 'még nem futott', en: 'has not run yet', de: 'noch nie gelaufen' },
  notClosed: { hu: 'nincs lezárva', en: 'not closed', de: 'nicht abgeschlossen' },
  closed: { hu: 'lezárva', en: 'closed', de: 'abgeschlossen' },
  noJobs: { hu: 'nincs ütemezett feladat', en: 'no scheduled tasks', de: 'keine geplanten Aufgaben' },
  offTag: { hu: '[ki] ', en: '[off] ', de: '[aus] ' },
  jobLine: {
    hu: (next: string, last: string) => ` · következő ${next} · utolsó ${last}`,
    en: (next: string, last: string) => ` · next ${next} · last ${last}`,
    de: (next: string, last: string) => ` · nächster ${next} · letzter ${last}`,
  },
  description: { hu: 'leírás', en: 'description', de: 'Beschreibung' },
  jobMeta: {
    hu: (cron: string, tz: string, agent: string, type: string, on: boolean) => `cron: ${cron} (${tz}) · ágens: ${agent} · típus: ${type} · ${on ? 'engedélyezve' : 'KIKAPCSOLVA'}`,
    en: (cron: string, tz: string, agent: string, type: string, on: boolean) => `cron: ${cron} (${tz}) · agent: ${agent} · type: ${type} · ${on ? 'enabled' : 'OFF'}`,
    de: (cron: string, tz: string, agent: string, type: string, on: boolean) => `cron: ${cron} (${tz}) · Agent: ${agent} · Typ: ${type} · ${on ? 'aktiv' : 'AUSGESCHALTET'}`,
  },
  skipIfBusy: {
    hu: (yes: boolean, next: string) => `skipIfBusy: ${yes ? 'igen' : 'nem'} · következő: ${next}`,
    en: (yes: boolean, next: string) => `skipIfBusy: ${yes ? 'yes' : 'no'} · next: ${next}`,
    de: (yes: boolean, next: string) => `skipIfBusy: ${yes ? 'ja' : 'nein'} · nächster: ${next}`,
  },
  last5: { hu: 'Utolsó 5 futás:', en: 'Last 5 runs:', de: 'Letzte 5 Läufe:' },
  minutes: { hu: (n: number) => `${n} perc`, en: (n: number) => `${n} min`, de: (n: number) => `${n} Min.` },
  runningSeeRuns: { hu: 'Most fut: lásd /runs', en: 'Running now: see /runs', de: 'Läuft gerade: siehe /runs' },
  noPayload: { hu: 'nem kiolvasható (nincs payload)', en: 'not readable (no payload)', de: 'nicht lesbar (kein Payload)' },
  noToCc: { hu: 'nem kiolvasható (nincs to/cc a payloadban)', en: 'not readable (no to/cc in the payload)', de: 'nicht lesbar (kein to/cc im Payload)' },
  notJson: { hu: 'nem kiolvasható (a payload nem JSON)', en: 'not readable (the payload is not JSON)', de: 'nicht lesbar (der Payload ist kein JSON)' },
  noWindow: { hu: 'ablak nélkül', en: 'no window', de: 'ohne Frist' },
  expired: { hu: 'LEJÁRT', en: 'EXPIRED', de: 'ABGELAUFEN' },
  left: { hu: (v: string) => `még ${v}`, en: (v: string) => `${v} left`, de: (v: string) => `noch ${v}` },
  noApprovals: { hu: 'nincs jóváhagyásra váró tétel', en: 'nothing is waiting for approval', de: 'nichts wartet auf Freigabe' },
  requested: { hu: 'kérve', en: 'requested', de: 'angefragt' },
  approvalDetails: { hu: 'Részletek: /approvals <n>', en: 'Details: /approvals <n>', de: 'Details: /approvals <n>' },
  noSuchApproval: {
    hu: (n: number) => `Nincs ${n}. várakozó jóváhagyás. Lásd /approvals.`,
    en: (n: number) => `There is no waiting approval number ${n}. See /approvals.`,
    de: (n: number) => `Es gibt keine wartende Freigabe Nr. ${n}. Siehe /approvals.`,
  },
  payloadNone: { hu: '(nincs)', en: '(none)', de: '(keine)' },
  requestedBy: { hu: 'kérte', en: 'requested by', de: 'angefragt von' },
  recipients: { hu: 'címzettek', en: 'recipients', de: 'Empfänger' },
  window: { hu: 'ablak', en: 'window', de: 'Frist' },
  noData: { hu: 'nincs adat', en: 'no data', de: 'keine Daten' },
  usageTotal: {
    hu: (i: string, o: string, cr: string, cw: string, n: number) => `összesen: input ${i} · output ${o} · cache-olvasás ${cr} · cache-írás ${cw} · ${n} hívás`,
    en: (i: string, o: string, cr: string, cw: string, n: number) => `total: input ${i} · output ${o} · cache read ${cr} · cache write ${cw} · ${n} calls`,
    de: (i: string, o: string, cr: string, cw: string, n: number) => `gesamt: Input ${i} · Output ${o} · Cache gelesen ${cr} · Cache geschrieben ${cw} · ${n} Aufrufe`,
  },
  usageModel: {
    hu: (m: string, n: number, i: string, o: string, c: string) => `- ${m}: ${n} hívás · input ${i} · output ${o} · cache ${c}`,
    en: (m: string, n: number, i: string, o: string, c: string) => `- ${m}: ${n} calls · input ${i} · output ${o} · cache ${c}`,
    de: (m: string, n: number, i: string, o: string, c: string) => `- ${m}: ${n} Aufrufe · Input ${i} · Output ${o} · Cache ${c}`,
  },
  largest: { hu: 'legnagyobb', en: 'largest', de: 'am meisten verbraucht' },
  today: { hu: (d: string) => `MA (${d})`, en: (d: string) => `TODAY (${d})`, de: (d: string) => `HEUTE (${d})` },
  sevenDays: { hu: '7 NAP', en: '7 DAYS', de: '7 TAGE' },
  usageFoot: {
    hu: 'Tokenben, nem dollárban. Egy nap: /usage <ÉÉÉÉ-HH-NN> vagy /usage <n> (n nappal ezelőtt).',
    en: 'In tokens, not dollars. One day: /usage <YYYY-MM-DD> or /usage <n> (n days ago).',
    de: 'In Tokens, nicht in Dollar. Ein einzelner Tag: /usage <JJJJ-MM-TT> oder /usage <n> (vor n Tagen).',
  },
  usageUsage: {
    hu: 'Használat: /usage <ÉÉÉÉ-HH-NN> vagy /usage <n> (n nappal ezelőtt)',
    en: 'Usage: /usage <YYYY-MM-DD> or /usage <n> (n days ago)',
    de: 'Verwendung: /usage <JJJJ-MM-TT> oder /usage <n> (vor n Tagen)',
  },
  columns: { hu: (v: string) => `Oszlopok: ${v}`, en: (v: string) => `Columns: ${v}`, de: (v: string) => `Spalten: ${v}` },
  empty: { hu: 'üres', en: 'empty', de: 'leer' },
  waiting: { hu: 'VÁRAKOZIK', en: 'WAITING', de: 'WARTET' },
  assigned: { hu: 'HOZZÁD RENDELVE', en: 'ASSIGNED TO YOU', de: 'DIR ZUGEWIESEN' },
  subtasks: {
    hu: (n: number) => `${n} részfeladat`,
    en: (n: number) => `${n} ${n === 1 ? 'subtask' : 'subtasks'}`,
    de: (n: number) => `${n} ${n === 1 ? 'Teilaufgabe' : 'Teilaufgaben'}`,
  },
  nothingForYou: {
    hu: 'Nincs rád váró vagy hozzád rendelt nyitott kártya.',
    en: 'No open card is waiting for you or assigned to you.',
    de: 'Keine offene Karte wartet auf dich oder ist dir zugewiesen.',
  },
  more: { hu: (n: number) => `+${n} további: /board all`, en: (n: number) => `+${n} more: /board all`, de: (n: number) => `+${n} weitere: /board all` },
  oneCard: { hu: (ref: string, h: string) => `Egy kártya: /board ${ref} · ${h}`, en: (ref: string, h: string) => `One card: /board ${ref} · ${h}`, de: (ref: string, h: string) => `Eine Karte: /board ${ref} · ${h}` },
  numberArg: { hu: '<szám>', en: '<number>', de: '<Nummer>' },
  allOpen: { hu: (n: number) => `Minden nyitott kártya: ${n}`, en: (n: number) => `All open cards: ${n}`, de: (n: number) => `Alle offenen Karten: ${n}` },
  twiceColumn: {
    hu: (r: string) => `Kétszer adtál meg oszlopot: „${r}”.`,
    en: (r: string) => `You gave a column twice: "${r}".`,
    de: (r: string) => `Du hast zweimal eine Spalte angegeben: „${r}“.`,
  },
  twiceWho: {
    hu: (r: string) => `Kétszer adtál meg felelőst: „${r}”.`,
    en: (r: string) => `You gave an assignee twice: "${r}".`,
    de: (r: string) => `Du hast zweimal angegeben, wer zuständig ist: „${r}“.`,
  },
  unassigned: { hu: 'felelős nélkül', en: 'unassigned', de: 'ohne Zuständigen' },
  hints: { hu: 'Szűrők és példák: /board ?', en: 'Filters and examples: /board ?', de: 'Filter und Beispiele: /board ?' },
  open: { hu: 'NYITOTT', en: 'OPEN', de: 'OFFEN' },
  doneOnly: {
    hu: '(csak a még nem archivált kész kártyák)',
    en: '(only the done cards that are not archived yet)',
    de: '(nur erledigte Karten, die noch nicht archiviert sind)',
  },
  noAssignee: { hu: 'nincs felelős', en: 'no assignee', de: 'niemand zuständig' },
  archived: { hu: ' · ARCHIVÁLT', en: ' · ARCHIVED', de: ' · ARCHIVIERT' },
  createdUpdated: {
    hu: (c: string, u: string) => `létrehozva ${c} · frissítve ${u}`,
    en: (c: string, u: string) => `created ${c} · updated ${u}`,
    de: (c: string, u: string) => `erstellt ${c} · aktualisiert ${u}`,
  },
  parent: { hu: '↑ Szülő', en: '↑ Parent', de: '↑ Übergeordnete Karte' },
  subtasksHead: {
    hu: (open: number, done: number) => `Részfeladatok (${open} nyitott${done > 0 ? `, ${done} kész` : ''}):`,
    en: (open: number, done: number) => `Subtasks (${open} open${done > 0 ? `, ${done} done` : ''}):`,
    de: (open: number, done: number) => `Teilaufgaben (${open} offen${done > 0 ? `, ${done} erledigt` : ''}):`,
  },
  noDescription: { hu: '(nincs leírás)', en: '(no description)', de: '(keine Beschreibung)' },
  comments: { hu: (n: number) => `Kommentek (${n}):`, en: (n: number) => `Comments (${n}):`, de: (n: number) => `Kommentare (${n}):` },
  last10: {
    hu: (n: number) => `(csak az utolsó 10; összesen ${n})`,
    en: (n: number) => `(only the last 10; ${n} in total)`,
    de: (n: number) => `(nur die letzten 10; insgesamt ${n})`,
  },
  cardId: { hu: 'azonosító', en: 'id', de: 'ID' },
  customHead: { hu: 'Saját parancsok:', en: 'Custom commands:', de: 'Eigene Befehle:' },
  invalidHead: { hu: 'Érvénytelen definíciók:', en: 'Invalid definitions:', de: 'Ungültige Definitionen:' },
} satisfies Record<string, Tri<unknown>>

/** LANGDECMD1221: the builtin commands' texts and registry lines (exported for the language tests). */
export const BUILTIN_TEXT = B

// /board ? (the help), per language.
export function boardHelpLines(lang: L, handle: string, Name: string): string[] {
  if (lang === 'hu') {
    return [
      '/board: a kanban tábla',
      '',
      '/board          ami rád vár (várakozik + hozzád rendelt)',
      '/board 41       egy kártya, részfeladataival',
      '/board all      minden nyitott kártya, fában',
      '',
      'Egy oszlop:',
      '  w várakozik · p tervezett · i folyamatban',
      '  t tesztelés · d kész (még nem archivált)',
      '',
      'Kié:',
      '  me       a tiéd',
      `  ${handle.padEnd(8)} ${handle === 'bot' ? 'a boté' : `${Name} kártyái`}`,
      '  -        senkié',
      '  samu     bárki más, név szerint',
      '',
      'Példák:',
      '  /board w          mi várakozik',
      '  /board p me       a tervezett feladataid',
      `  /board ${handle.padEnd(10)} ${Name} minden nyitott kártyája`,
      `  /board w ${handle.padEnd(8)} ami ${nalNel(Name)} várakozik`,
    ]
  }
  if (lang === 'en') {
    return [
      '/board: the kanban board',
      '',
      '/board          what waits for you (waiting + assigned to you)',
      '/board 41       one card, with its subtasks',
      '/board all      every open card, as a tree',
      '',
      'One column:',
      '  w waiting · p planned · i in progress',
      '  t testing · d done (not archived yet)',
      '',
      'Whose:',
      '  me       yours',
      `  ${handle.padEnd(8)} ${handle === 'bot' ? 'the bot\'s' : `${Name}'s cards`}`,
      '  -        nobody\'s',
      '  anna     anyone else, by name',
      '',
      'Examples:',
      '  /board w          what is waiting',
      '  /board p me       your planned tasks',
      `  /board ${handle.padEnd(10)} every open card of ${Name}`,
      `  /board w ${handle.padEnd(8)} what is waiting with ${Name}`,
    ]
  }
  return [
    '/board: das Kanban-Board',
    '',
    '/board          was auf dich wartet (wartet + dir zugewiesen)',
    '/board 41       eine Karte mit ihren Teilaufgaben',
    '/board all      alle offenen Karten als Baum',
    '',
    'Eine Spalte:',
    '  w wartet · p geplant · i in Arbeit',
    '  t im Test · d erledigt (noch nicht archiviert)',
    '',
    'Wer zuständig ist:',
    '  me       du',
    `  ${handle.padEnd(8)} ${handle === 'bot' ? 'der Bot' : Name}`,
    '  -        niemand',
    '  anna     jemand anderes, mit Namen',
    '',
    'Beispiele:',
    '  /board w          was wartet',
    '  /board p me       deine geplanten Aufgaben',
    `  /board ${handle.padEnd(10)} alle offenen Karten von ${Name}`,
    `  /board w ${handle.padEnd(8)} was bei ${Name} wartet`,
  ]
}

// The registry's descriptions and usages, and the short replies of the registration block.
const R = {
  help: { hu: 'ez a parancslista', en: 'this list of commands', de: 'diese Befehlsliste' },
  status: { hu: 'rendszer-állapot', en: 'system status', de: 'Systemstatus' },
  queue: { hu: 'mi vár rád, mi indul magától', en: 'what waits for you, what starts on its own', de: 'was auf dich wartet, was von selbst startet' },
  runs: {
    hu: 'futó körök; <n>: egy kör részletei a futó hívásokkal',
    en: 'running rounds; <n>: the details of one round with its running calls',
    de: 'laufende Runden; <n>: Details einer Runde mit den laufenden Aufrufen',
  },
  runsUsage: { hu: 'Használat: /runs vagy /runs <n>', en: 'Usage: /runs or /runs <n>', de: 'Verwendung: /runs oder /runs <n>' },
  jobsUsage: { hu: '/jobs [<név>]', en: '/jobs [<name>]', de: '/jobs [<Name>]' },
  jobs: {
    hu: 'ütemezett feladatok; <név>: részletek, utolsó 5 futás',
    en: 'scheduled tasks; <name>: details, last 5 runs',
    de: 'geplante Aufgaben; <Name>: Details, letzte 5 Läufe',
  },
  noSuchJob: {
    hu: (n: string) => `Nincs ilyen feladat: ${n}. Lásd /jobs.`,
    en: (n: string) => `No such task: ${n}. See /jobs.`,
    de: (n: string) => `Diese Aufgabe gibt es nicht: ${n}. Siehe /jobs.`,
  },
  approvals: {
    hu: 'jóváhagyásra várók; <n>: teljes tartalom, címzettek, hash, ablak',
    en: 'waiting for approval; <n>: full content, recipients, hash, window',
    de: 'offene Freigaben; mit <n>: vollständiger Inhalt, Empfänger, Hash, Frist',
  },
  approvalsUsage: { hu: 'Használat: /approvals vagy /approvals <n>', en: 'Usage: /approvals or /approvals <n>', de: 'Verwendung: /approvals oder /approvals <n>' },
  model: {
    hu: 'mi fut most, meddig, és mire válthatsz',
    en: 'what runs now, until when, and what you can switch to',
    de: 'was gerade läuft, bis wann, und worauf du wechseln kannst',
  },
  modelDetails: {
    hu: 'a modell-állapot technikai részletei (azonosítók, források, mérés)',
    en: 'technical details of the model state (ids, sources, measurement)',
    de: 'technische Details zum Modell (IDs, Quellen, Messung)',
  },
  context: { hu: 'kontextus mérete, küszöb, session kora', en: 'context size, threshold, session age', de: 'Kontextgröße, Schwelle, Alter der Sitzung' },
  usageUsage: { hu: '/usage [<nap>]', en: '/usage [<day>]', de: '/usage [<Tag>]' },
  usage: {
    hu: 'token-fogyasztás, ma és 7 nap, modell szerint; <nap>: egy nap bontása',
    en: 'token use, today and 7 days, by model; <day>: one day broken down',
    de: 'Token-Verbrauch heute und über 7 Tage, nach Modell; <Tag>: ein einzelner Tag aufgeschlüsselt',
  },
  boardUsage: {
    hu: (h: string) => `/board [<szám>|w|p|i|t|d|all] [me|${h}|-]`,
    en: (h: string) => `/board [<number>|w|p|i|t|d|all] [me|${h}|-]`,
    de: (h: string) => `/board [<Nummer>|w|p|i|t|d|all] [me|${h}|-]`,
  },
  board: {
    hu: (h: string) => `kanban: ami rád vár; <szám>: egy kártya; w/p/i/t/d: egy oszlop; me, ${h}, -: kié; all: minden, fában`,
    en: (h: string) => `kanban: what waits for you; <number>: one card; w/p/i/t/d: one column; me, ${h}, -: whose; all: everything, as a tree`,
    de: (h: string) => `Kanban: was auf dich wartet; <Nummer>: eine Karte; w/p/i/t/d: eine Spalte; me, ${h}, -: wer zuständig ist; all: alles als Baum`,
  },
  noSuchCard: {
    hu: (r: string) => `Nincs ilyen nyitott kártya: ${r}. Minden nyitott kártya: /board all`,
    en: (r: string) => `No such open card: ${r}. All open cards: /board all`,
    de: (r: string) => `Keine offene Karte mit dieser Nummer: ${r}. Alle offenen Karten: /board all`,
  },
  boardReadOnly: {
    hu: (h: string) => `A /board csak olvas; kártyát írni innen nem lehet. Legfeljebb egy oszlopot és egy felelőst kap. ${h}`,
    en: (h: string) => `/board only reads; you cannot write a card from here. It takes at most one column and one assignee. ${h}`,
    de: (h: string) => `/board zeigt nur an, Karten änderst du hier nicht. Als Filter gehen höchstens eine Spalte und eine zuständige Person. ${h}`,
  },
  commands: { hu: 'a saját parancsaid, az érvénytelenek külön', en: 'your custom commands, the invalid ones separately', de: 'deine eigenen Befehle, ungültige gesondert' },
  options: {
    hu: 'a Discord-csatorna kapcsolói, értékkel és az állítás helyével',
    en: 'the Discord channel\'s switches, with their value and where to set them',
    de: 'die Schalter des Discord-Kanals, mit Wert und wo man sie einstellt',
  },
  contextClear: {
    hu: 'azonnali /clear (foglalt sessionnél nem)',
    en: 'an immediate /clear (not while the session is busy)',
    de: 'sofortiges /clear (nicht, solange die Sitzung beschäftigt ist)',
  },
  stopUsage: { hu: '/stop <indok>', en: '/stop <reason>', de: '/stop <Grund>' },
  stop: {
    hu: 'piros gomb: a flotta fagyasztása (feloldás a dashboardon, bejelentkezve)',
    en: 'red button: freeze the fleet (lifted on the dashboard, logged in)',
    de: 'roter Knopf: die Flotte einfrieren (aufheben im Dashboard, angemeldet)',
  },
  stopNoReason: {
    hu: 'Írd mögé az okát: /stop <indok>. A gazda-üzenet és a napló is ezt mutatja.',
    en: 'Write the reason after it: /stop <reason>. The owner message and the log both show it.',
    de: 'Schreib den Grund dahinter: /stop <Grund>. Die Nachricht an den Inhaber und das Protokoll zeigen ihn.',
  },
  stopTooLong: {
    hu: (n: number) => `Az indok legfeljebb ${n} karakter lehet.`,
    en: (n: number) => `The reason can be at most ${n} characters.`,
    de: (n: number) => `Der Grund darf höchstens ${n} Zeichen lang sein.`,
  },
  stopped: {
    hu: (stop: boolean, r: string) => `🛑 A flotta ${stop ? 'LEÁLLÍTVA' : 'FAGYASZTVA'}: ${r}\nFeloldás: a dashboardon, bejelentkezve (Feloldás gomb a piros sávban).`,
    en: (stop: boolean, r: string) => `🛑 The fleet is ${stop ? 'STOPPED' : 'FROZEN'}: ${r}\nTo lift it: on the dashboard, logged in (the Lift button in the red bar).`,
    de: (stop: boolean, r: string) => `🛑 Die Flotte ist ${stop ? 'GESTOPPT' : 'EINGEFROREN'}: ${r}\nAufheben: im Dashboard, angemeldet (Knopf „Aufheben“ im roten Balken).`,
  },
  resume: { hu: 'a fagyasztás feloldása: hol és hogyan', en: 'lifting the freeze: where and how', de: 'Einfrieren aufheben: wo und wie' },
  notFrozen: { hu: 'A flotta nincs fagyasztva.', en: 'The fleet is not frozen.', de: 'Die Flotte ist nicht eingefroren.' },
  frozen: {
    hu: (stop: boolean, by: string, r: string, gromzo: boolean) => `A flotta ${stop ? 'leállítva' : 'fagyasztva'} (${by}): ${r}\nFeloldani csak a dashboardon lehet, a dashboard-jelszóval bejelentkezve: a piros sáv Feloldás gombja. Innen nem${gromzo ? ', mert ahhoz bejelentkezés kell' : ', mert ez az út a közös tokennel fut'}.`,
    en: (stop: boolean, by: string, r: string, gromzo: boolean) => `The fleet is ${stop ? 'stopped' : 'frozen'} (${by}): ${r}\nIt can only be lifted on the dashboard, logged in with the dashboard password: the Lift button in the red bar. Not from here, because ${gromzo ? 'that takes a login' : 'this path runs on the shared token'}.`,
    de: (stop: boolean, by: string, r: string, gromzo: boolean) => `Die Flotte ist ${stop ? 'gestoppt' : 'eingefroren'} (${by}): ${r}\nAufheben geht nur im Dashboard, angemeldet mit dem Dashboard-Passwort: Knopf „Aufheben“ im roten Balken. Von hier aus nicht, weil ${gromzo ? 'dafür eine Anmeldung nötig ist' : 'dieser Weg mit dem gemeinsamen Token läuft'}.`,
  },
  runsStop: { hu: 'a futó kör megszakítása', en: 'interrupt the running round', de: 'die laufende Runde abbrechen' },
  jobsWriteUsage: { hu: '/jobs <név> on|off|run|skip <nonce>', en: '/jobs <name> on|off|run|skip <nonce>', de: '/jobs <Name> on|off|run|skip <nonce>' },
  jobsWrite: {
    hu: 'feladat be/ki, futtatás most, következő kihagyása',
    en: 'task on/off, run now, skip the next run',
    de: 'Aufgabe an/aus, jetzt ausführen, nächsten Lauf überspringen',
  },
  approvalsWrite: { hu: 'jóváhagyás, elutasítás, megújítás', en: 'approve, reject, renew', de: 'freigeben, ablehnen, verlängern' },
} satisfies Record<string, Tri<unknown>>

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? `${one.slice(0, n)}…` : one
}

export const BUILTIN_REGISTRY_TEXT = R

// ---- /status ----------------------------------------------------------------

async function statusText(channel?: CommandChannel): Promise<string> {
  const lang = commandLang()
  // The external lookup runs in parallel and never blocks the local rows.
  const [system, anthropic] = await Promise.all([
    getSystemStatus({ channel }),
    fetchAnthropicStatus().catch(() => null),
  ])
  const row: StatusRow = {
    label: statusLabel('Anthropic', lang),
    source: 'status.claude.com',
    value: anthropic === null || anthropic.error
      ? notMeasurable(B.anthropicDown[lang], lang)
      : anthropic.overall,
  }
  // The owner-facing Modell row (same wording as /model); the /api/status JSON
  // keeps its technical value.
  const ms = modelStateLine(modelSummaryInput())
  const owner = {
    ...system,
    blocks: system.blocks.map(b => ({
      ...b,
      rows: b.rows.map(r => huStatusLabel(r.label) === 'Modell' ? { ...r, value: ms.line + (ms.warn ? B.modelDiffers[lang] : '') } : r),
    })),
  }
  return formatSystemStatus(owner, { [statusLabel('RENDSZER', lang)]: [row] }, lang)
}

// ---- /model (status) --------------------------------------------------------

// A /model effort sent in this session wins over the configured default: the
// CLI takes it at once, and the transcript never carries it, so the status
// could only name the config before (ELSOKOR922 Phase 7 A-smoke).
export function effortLine(
  configured: { value: string; source: string } | null,
  sent: { level: string; at: number } | null,
  lang: CommandLang = commandLang(),
): string {
  const v = sent
    ? B.effortSent[lang](sent.level, formatDayClock(sent.at, undefined, lang))
    : configured ? `${configured.value} (${configured.source})` : B.effortUnset[lang]
  return B.effortLine[lang](v)
}

// The "Most fut" block. A measurement is only as fresh as the last assistant
// line: it is shown with its time, a /model sent after it is named as not yet
// measured, and the "eltér" warning compares against what SHOULD run now (the
// hold's model during a hold, else the configured one) -- ELSOKOR922 Phase 7
// A-smoke: after the 14:52 revert, /model still read "opus" from the 14:47
// turn and warned that it differed from the configured sonnet.
export function measuredModelLines(
  measured: { model: string; atMs: number } | null,
  lastSent: LastSent | null,
  holdModel: string | null,
  configured: string,
  lang: CommandLang = commandLang(),
): { head: string[]; warn: string | null } {
  const clock = (ms: number) => formatDayClock(ms, undefined, lang)
  const head: string[] = []
  const pending = lastSent !== null && (measured === null || lastSent.at > measured.atMs)
  if (pending && lastSent?.acked) {
    // The CLI confirmed the switch after the last measured turn: that turn's
    // model is history. Owner feedback: "Átváltva" next to a "Most fut" still
    // naming the old model read as a contradiction.
    head.push(B.runningAcked[lang](lastSent.model, clock(lastSent.at)))
  } else {
    head.push(B.runningNow[lang](measured ? B.lastRound[lang](measured.model, clock(measured.atMs)) : notMeasurable(B.noAssistant[lang], lang)))
    if (pending && lastSent) head.push(B.sentSince[lang](lastSent.model, clock(lastSent.at)))
  }
  const expected = holdModel ?? configured
  const warn = measured && !pending && modelsDiffer(expected, measured.model)
    ? B.differsFrom[lang](holdModel !== null)
    : null
  return { head, warn }
}

// ---- /model: the owner's view (owner feedback 2026-09-24) -------------------
//
// The detailed view (model ids, config sources, measurement times) read like a
// debug dump on Telegram: "Most fut: nem mérhető (nincs assistant-sor ...)",
// "(.env MAIN_AGENT_MODEL)", "visszamérni nem tudjuk". This view says what
// runs, for how long, and what to type; the old text is /model details.

export interface ModelSummaryInput {
  measured: { model: string; atMs: number } | null
  lastSent: LastSent | null
  hold: HoldState | null
  configured: string
  effortConfigured: string | null
  effortSent: string | null
  choices: Array<{ name: string; id: string; purpose?: string }> | null
  now: number
}

// A choice's short name for a model id (opus, sonnet, ...), else the id itself.
export function shortModelName(id: string | null, choices: ModelSummaryInput['choices']): string {
  if (!id) return '?'
  const c = (choices ?? []).find(x => !modelsDiffer(x.id, id))
  return c ? c.name : id
}

// "16:20" when it is today, "09. 25. 16:20" otherwise.
function clockShort(ms: number, now: number, lang: CommandLang = 'hu'): string {
  const a = formatDayClock(ms, undefined, lang), b = formatDayClock(now, undefined, lang)
  return a.slice(0, -5) === b.slice(0, -5) ? a.slice(-5) : a
}

function purposeShort(p?: string): string {
  return (p ?? '').replace(/\s*\([^)]*\)\s*$/, '').trim()
}

// The one-line model state, shared by /model and the /status "Modell" row.
export function modelStateLine(i: ModelSummaryInput, lang: CommandLang = commandLang()): { line: string; warn: string | null } {
  const short = (id: string | null) => shortModelName(id, i.choices)
  const pending = i.lastSent !== null && (i.measured === null || i.lastSent.at > i.measured.atMs)
  const expected = i.hold?.model ?? i.configured
  let line: string
  if (i.hold?.model) {
    line = B.holdLine[lang](short(i.hold.model), clockShort(i.hold.until, i.now, lang), formatSpan(Math.round((i.hold.until - i.now) / 1000), lang))
  } else {
    line = `${short(i.configured)}${B.defaultTag[lang]}`
  }
  if (pending && i.lastSent && !i.lastSent.acked) line += B.notAcked[lang]
  else if (i.measured === null && !pending) line += B.measureNext[lang]
  const warn = i.measured && !pending && modelsDiffer(expected, i.measured.model)
    ? B.runsInstead[lang](short(i.measured.model), !!i.hold?.model, short(expected))
    : null
  return { line, warn }
}

export function modelSummary(i: ModelSummaryInput, lang: CommandLang = commandLang()): string {
  const short = (id: string | null) => shortModelName(id, i.choices)
  const { line, warn } = modelStateLine(i, lang)
  const out: string[] = [B.modelHead[lang](line)]
  if (warn) out.push(warn)
  if (i.hold?.model && i.hold.revert_to) out.push(B.backTo[lang](short(i.hold.revert_to)))
  const effort = i.hold?.effort ?? i.effortSent ?? i.effortConfigured
  if (effort) {
    const tag = i.hold?.effort ? B.tempTag[lang] : i.effortSent ? '' : B.defaultTag[lang]
    out.push(`Effort: ${effort}${tag}`)
  }
  if (!i.hold) out.push(B.noHold[lang])
  out.push('')
  if (i.choices === null) out.push(B.onlyConfigured[lang])
  else out.push(B.available[lang](i.choices.map(c => purposeShort(c.purpose) ? `${c.name} (${purposeShort(c.purpose)})` : c.name).join(' · ')))
  const current = short(i.hold?.model ?? i.configured)
  const example = (i.choices ?? []).find(c => c.name !== current)?.name
  out.push([
    example ? B.switchEx[lang](example) : null,
    i.hold ? B.backNow[lang] : null,
    B.helpHint[lang],
  ].filter(Boolean).join(' · '))
  return out.join('\n')
}

export function modelHelpText(i: ModelSummaryInput = modelSummaryInput(), lang: CommandLang = commandLang()): string {
  const names = (i.choices ?? []).map(c => c.name)
  const withEffort = (i.choices ?? []).filter(c => modelSupportsEffort(c.id)).map(c => c.name)
  const a = names[0] ?? 'opus'
  const e = withEffort[0] ?? a
  const efforts = `${EFFORT_LEVELS.join(' · ')}${names.some(n => !withEffort.includes(n)) ? B.noEffort[lang](names.filter(n => !withEffort.includes(n)).join(', ')) : ''}`
  return B.modelHelp[lang](names.join(' · '), efforts, a, e).join('\n')
}

export function modelSummaryInput(now = Date.now()): ModelSummaryInput {
  const conf = configuredModelWithSource()
  const h = readHold(MODEL_HOLD_FILE)
  const since = getAgentRunningSince(MAIN_AGENT_ID, MAIN_CHANNELS_SESSION)
  let choices: ModelSummaryInput['choices'] = null
  try {
    const c = readChoiceList(MODEL_CHOICES_FILE, conf.model)
    if (c.fromFile) choices = c.choices
  } catch { /* the details view names the error */ }
  return {
    measured: readLastAssistantModel(PROJECT_ROOT, configDirFor(MAIN_AGENT_ID)),
    lastSent: readLastSent(MODEL_LAST_SENT_FILE),
    hold: h.state ?? null,
    configured: conf.model,
    effortConfigured: readConfiguredEffort()?.value ?? null,
    effortSent: readEffortSent(EFFORT_SENT_FILE, since === null ? null : since * 1000)?.level ?? null,
    choices,
    now,
  }
}

export function modelStatusText(lang: CommandLang = commandLang()): string {
  const lines: string[] = []
  const conf = configuredModelWithSource(lang)
  const h = readHold(MODEL_HOLD_FILE)
  const m = measuredModelLines(
    readLastAssistantModel(PROJECT_ROOT, configDirFor(MAIN_AGENT_ID)),
    readLastSent(MODEL_LAST_SENT_FILE),
    h.state?.model ?? null,
    conf.model,
    lang,
  )
  lines.push(...m.head)
  lines.push(B.configured[lang](conf.model, conf.source))
  if (m.warn) lines.push(m.warn)
  const since = getAgentRunningSince(MAIN_AGENT_ID, MAIN_CHANNELS_SESSION)
  lines.push(effortLine(readConfiguredEffort(), readEffortSent(EFFORT_SENT_FILE, since === null ? null : since * 1000), lang))
  const hold = h.error
    ? notMeasurable(B.holdUnreadable[lang](h.error), lang)
    : h.state
      ? `${[h.state.model, h.state.effort ? `effort ${h.state.effort}` : null].filter(Boolean).join(' + ')}`
        + B.holdUntil[lang](formatDayClock(h.state.until, undefined, lang))
        + `${[h.state.revert_to, h.state.effort ? (h.state.revert_effort ? `effort ${h.state.revert_effort}` : B.effortNoDefault[lang]) : null].filter(Boolean).join(' + ')}`
        + `${h.state.verify_pending ? B.notMeasuredBack[lang] : ''}`
      : B.none[lang]
  lines.push(B.holdRow[lang](hold))
  lines.push('')
  let choices: string
  try {
    const c = readChoiceList(MODEL_CHOICES_FILE, conf.model)
    choices = !c.fromFile
      ? B.choicesMissing[lang](conf.model)
      : '\n' + c.choices.map(x => `- ${x.name} = ${x.id}${x.purpose ? ` (${x.purpose})` : ''}`).join('\n')
  } catch (err) {
    choices = notMeasurable(B.choicesUnreadable[lang](err instanceof Error ? err.message : String(err)), lang)
  }
  lines.push(B.available[lang](choices))
  // A parameterised view carries no usage hints (owner feedback 2026-09-24):
  // how to switch is the main /model's footer and /model ?.
  return lines.join('\n')
}

// ---- /context (status) ------------------------------------------------------

export function contextStatusText(now = Date.now(), lang: CommandLang = commandLang()): string {
  const tokens = readContextTokensFromProjectDir(PROJECT_ROOT, configDirFor(MAIN_AGENT_ID))
  const gate = readGateConfig(MAIN_AGENT_ID)
  const state = readGateRunState(MAIN_AGENT_ID)
  const since = getAgentRunningSince(MAIN_AGENT_ID, MAIN_CHANNELS_SESSION)
  return [
    B.ctxSize[lang](tokens === null ? notMeasurable(B.noUsage[lang], lang) : formatTokens(tokens)),
    B.clearThreshold[lang](gate.enabled ? formatTokens(gate.thresholdTokens) : B.gateOff[lang]),
    B.sessionAge[lang](since === null ? notMeasurable(B.noTmux[lang], lang) : formatDuration(Math.floor(now / 1000) - since, lang)),
    B.lastClear[lang](state.lastClearAt ? formatDayClock(state.lastClearAt, undefined, lang) : B.notRecorded[lang]),
  ].join('\n')
}

// ---- /jobs ------------------------------------------------------------------

export function nextRunText(schedule: string, tz: string = APP_TZ, lang: CommandLang = commandLang()): string {
  try {
    return formatDayClock(computeNextRun(schedule, tz) * 1000, tz, lang)
  } catch {
    return B.badCron[lang]
  }
}

function lastRunText(name: string, lang: CommandLang): string {
  const h = listTaskRunHistory(name, 1)[0]
  if (!h) return B.neverRan[lang]
  const end = h.completed_at === null ? B.notClosed[lang] : (h.outcome ?? B.closed[lang])
  return `${formatDayClock(h.ts, undefined, lang)} ${h.status}/${end}`
}

export function jobsListText(tasks: ScheduledTask[], tz: string = APP_TZ, lang: CommandLang = commandLang()): string {
  if (tasks.length === 0) return B.noJobs[lang]
  return tasks
    .map(t => `${t.enabled ? '' : B.offTag[lang]}${t.name} · ${t.schedule}${B.jobLine[lang](t.enabled ? nextRunText(t.schedule, tz, lang) : '-', lastRunText(t.name, lang))}`)
    .join('\n\n')
}

export function jobDetailText(t: ScheduledTask, tz: string = APP_TZ, lang: CommandLang = commandLang()): string {
  const hist = listTaskRunHistory(t.name, 5)
  const lines = [
    t.name,
    `${B.description[lang]}: ${clip(t.description ?? '', 200) || '-'}`,
    B.jobMeta[lang](t.schedule, tz, t.agent, t.type ?? 'task', !!t.enabled),
    B.skipIfBusy[lang](!!t.skipIfBusy, t.enabled ? nextRunText(t.schedule, tz, lang) : '-'),
    '',
    B.last5[lang],
  ]
  if (hist.length === 0) lines.push(B.none[lang])
  for (const h of hist) {
    const end = h.completed_at === null ? B.notClosed[lang] : `${h.outcome ?? B.closed[lang]}${h.duration_ms !== null ? `, ${B.minutes[lang](Math.round(h.duration_ms / 60000))}` : ''}`
    lines.push(`- ${formatDayClock(h.ts, undefined, lang)} ${h.status} · ${end}`)
  }
  if (hist[0] && hist[0].completed_at === null && (hist[0].status === 'fired' || hist[0].status === 'fired_late')) {
    lines.push('', B.runningSeeRuns[lang])
  }
  return lines.join('\n')
}

// ---- /approvals -------------------------------------------------------------

export function approvalRecipients(a: Approval, lang: CommandLang = commandLang()): string {
  if (!a.action_payload) return B.noPayload[lang]
  try {
    const p = JSON.parse(a.action_payload) as Record<string, unknown>
    const list = (v: unknown) => Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : []
    const to = [...list(p.to), ...list(p.recipients)]
    const cc = list(p.cc)
    const bcc = list(p.bcc)
    if (!to.length && !cc.length && !bcc.length) return B.noToCc[lang]
    return [to.length ? `to: ${to.join(', ')}` : '', cc.length ? `cc: ${cc.join(', ')}` : '', bcc.length ? `bcc: ${bcc.join(', ')}` : '']
      .filter(Boolean).join(' · ')
  } catch {
    return B.notJson[lang]
  }
}

function windowText(a: Approval, nowSec: number, lang: CommandLang): string {
  if (a.timeout_at === null) return B.noWindow[lang]
  if (a.timeout_at <= nowSec) return B.expired[lang]
  return B.left[lang](formatSpan(a.timeout_at - nowSec, lang))
}

export function approvalsListText(now = Date.now(), lang: CommandLang = commandLang()): string {
  const nowSec = Math.floor(now / 1000)
  const list = listApprovals({ status: 'pending', limit: 50 })
  if (list.length === 0) return B.noApprovals[lang]
  return [
    ...list.map((a, i) => `${i + 1}. ${a.category} · ${clip(a.action_description, 60)} · ${approvalRecipients(a, lang)} · ${B.requested[lang]} ${formatDayClock(a.requested_at * 1000, undefined, lang)} · ${windowText(a, nowSec, lang)}`),
    '',
    B.approvalDetails[lang],
  ].join('\n')
}

// Read-only: never changes the approval's state.
export function approvalDetailText(n: number, now = Date.now(), lang: CommandLang = commandLang()): string {
  const list = listApprovals({ status: 'pending', limit: 50 })
  const a = list[n - 1]
  if (!a) return B.noSuchApproval[lang](n)
  const nowSec = Math.floor(now / 1000)
  let payload = a.action_payload ?? B.payloadNone[lang]
  try { payload = JSON.stringify(JSON.parse(payload), null, 2) } catch { /* raw */ }
  return [
    `${a.category} · ${B.requestedBy[lang]}: ${a.agent_id} · ${formatDayClock(a.requested_at * 1000, undefined, lang)}`,
    `${B.recipients[lang]}: ${approvalRecipients(a, lang)}`,
    `${B.window[lang]}: ${windowText(a, nowSec, lang)}`,
    `hash: ${a.content_hash ? a.content_hash.slice(0, 12) : B.none[lang]}`,
    '',
    a.action_description,
    '',
    payload.length > 3000 ? `${payload.slice(0, 3000)}…` : payload,
  ].join('\n')
}

// ---- /usage (tokens only, never dollars: costops-ledger contract) -----------

function tzOffsetMs(utcMs: number, tz: string): number {
  const s = new Date(utcMs).toLocaleString('sv-SE', { timeZone: tz })
  return Date.parse(`${s.replace(' ', 'T')}Z`) - utcMs
}

/** Epoch ms of 00:00 of `ymd` (YYYY-MM-DD) in `tz`. */
export function dayStartMs(ymd: string, tz: string = APP_TZ): number {
  const guess = Date.parse(`${ymd}T00:00:00Z`)
  return guess - tzOffsetMs(guess, tz)
}

export function ymdInTz(ms: number, tz: string = APP_TZ): string {
  return new Date(ms).toLocaleDateString('sv-SE', { timeZone: tz })
}

function usageBlock(title: string, fromSec: number, toSec: number | undefined, lang: CommandLang): string[] {
  const summary = getTokenSummary(fromSec, toSec)
  const dist = getModelDistribution(fromSec, toSec)
  const tot = summary.reduce((acc, s) => ({
    in: acc.in + s.totalInput, out: acc.out + s.totalOutput,
    cr: acc.cr + s.totalCacheRead, cc: acc.cc + s.totalCacheCreation, calls: acc.calls + s.totalCalls,
  }), { in: 0, out: 0, cr: 0, cc: 0, calls: 0 })
  const lines = [title]
  if (tot.calls === 0) {
    lines.push(B.noData[lang])
    return lines
  }
  lines.push(B.usageTotal[lang](formatTokens(tot.in), formatTokens(tot.out), formatTokens(tot.cr), formatTokens(tot.cc), tot.calls))
  for (const d of dist.slice(0, 6)) {
    lines.push(B.usageModel[lang](d.model, d.count, formatTokens(d.totalInput), formatTokens(d.totalOutput), formatTokens(d.totalCacheRead)))
  }
  const top = [...summary].sort((a, b) => (b.totalInput + b.totalOutput + b.totalCacheCreation) - (a.totalInput + a.totalOutput + a.totalCacheCreation)).slice(0, 3)
  lines.push(`${B.largest[lang]}: ${top.map(s => `${s.agent} ${formatTokens(s.totalInput + s.totalOutput + s.totalCacheCreation)}`).join(', ')}`)
  return lines
}

export function usageText(now = Date.now(), tz: string = APP_TZ, lang: CommandLang = commandLang()): string {
  const today = dayStartMs(ymdInTz(now, tz), tz)
  return [
    ...usageBlock(B.today[lang](ymdInTz(now, tz)), Math.floor(today / 1000), undefined, lang),
    '',
    ...usageBlock(B.sevenDays[lang], Math.floor((now - 7 * 86400_000) / 1000), undefined, lang),
    '',
    B.usageFoot[lang],
  ].join('\n')
}

export function usageDayText(arg: string, now = Date.now(), tz: string = APP_TZ, lang: CommandLang = commandLang()): string {
  let ymd: string
  if (/^\d{4}-\d{2}-\d{2}$/.test(arg)) ymd = arg
  else if (/^\d{1,3}$/.test(arg)) ymd = ymdInTz(now - Number(arg) * 86400_000, tz)
  else return B.usageUsage[lang]
  const from = dayStartMs(ymd, tz)
  const to = dayStartMs(ymdInTz(from + 36 * 3600_000, tz), tz) - 1000
  return usageBlock(ymd, Math.floor(from / 1000), Math.floor(to / 1000), lang).join('\n')
}

// ---- /board (read only) -----------------------------------------------------

const STATUSES: KanbanCard['status'][] = ['planned', 'in_progress', 'testing', 'waiting', 'done']

// Telegram lines are narrow (owner screenshot 2026-09-24: every /board line
// wrapped in two; "#36" became a hashtag link). A line is "41) title", the
// status sits in the group header, the assignee only when it is not the owner,
// and a child says whose it is (↑64) -- the owner archived three children as
// if they were standalone tasks, because the flat list never showed a parent.
const TITLE_MAX = 40

function openCards(cards: KanbanCard[]): KanbanCard[] {
  return cards.filter(c => c.archived_at === null && c.status !== 'done')
}

function seqOf(c: KanbanCard): string {
  return String(c.seq ?? '?')
}

function isOwner(assignee: string | null, owner: string): boolean {
  return (assignee ?? '').toLocaleLowerCase('hu') === owner.toLocaleLowerCase('hu')
}

function cardLine(c: KanbanCard, owner: string, byId: Map<string, KanbanCard>, opts: { parentMark: boolean } = { parentMark: true }): string {
  const who = c.assignee && !isOwner(c.assignee, owner) ? ` · ${c.assignee}` : ''
  const parent = c.parent_id ? byId.get(c.parent_id) : undefined
  const up = opts.parentMark && parent ? ` ↑${seqOf(parent)}` : ''
  return `${seqOf(c)}) ${clip(c.title, TITLE_MAX)}${who}${up}`
}

function openChildren(parent: KanbanCard, open: KanbanCard[]): KanbanCard[] {
  return open.filter(c => c.parent_id === parent.id)
}

export function boardText(cards: KanbanCard[], owner: string = OWNER_NAME, lang: CommandLang = commandLang()): string {
  const live = cards.filter(c => c.archived_at === null)
  const open = openCards(cards)
  const byId = new Map(cards.map(c => [c.id, c]))
  const counts = STATUSES.map(st => [st, live.filter(c => c.status === st).length] as const)
    .filter(([, n]) => n > 0).map(([st, n]) => `${st} ${n}`).join(' · ')
  const waiting = open.filter(c => c.status === 'waiting')
  const assigned = open.filter(c => c.status !== 'waiting' && isOwner(c.assignee, owner))
  const lines = [B.columns[lang](counts || B.empty[lang])]
  const LIMIT = 30
  let shown = 0
  let first: KanbanCard | undefined
  for (const [title, group] of [[B.waiting[lang], waiting], [B.assigned[lang], assigned]] as const) {
    if (group.length === 0) continue
    lines.push('', `${title} (${group.length})`)
    for (const c of group) {
      if (shown >= LIMIT) break
      lines.push(cardLine(c, owner, byId))
      const kids = openChildren(c, open).length
      if (kids > 0) lines.push(`    └ ${B.subtasks[lang](kids)}`)
      first ??= c
      shown++
    }
  }
  if (shown === 0) lines.push('', B.nothingForYou[lang])
  const total = waiting.length + assigned.length
  if (total > shown) lines.push(B.more[lang](total - shown))
  lines.push('', B.oneCard[lang](first ? seqOf(first) : B.numberArg[lang], boardHints(lang)))
  return lines.join('\n')
}

// /board all: every open card by column, uncut; children nested under their
// parent (in the parent's column), with their own status when it differs.
export function boardAllText(cards: KanbanCard[], owner: string = OWNER_NAME, lang: CommandLang = commandLang()): string {
  const open = openCards(cards)
  const byId = new Map(cards.map(c => [c.id, c]))
  const openIds = new Set(open.map(c => c.id))
  // A child whose parent is closed/archived stands on its own (with its ↑mark).
  const roots = open.filter(c => !c.parent_id || !openIds.has(c.parent_id))
  const lines = [B.allOpen[lang](open.length)]
  for (const st of STATUSES.filter(x => x !== 'done')) {
    const col = roots.filter(c => c.status === st)
    if (col.length === 0) continue
    lines.push('', `${st.toUpperCase()} (${col.length})`)
    const walk = (c: KanbanCard, depth: number, parentStatus: string | null) => {
      const status = parentStatus !== null && c.status !== parentStatus ? ` (${c.status})` : ''
      const line = cardLine(c, owner, byId, { parentMark: depth === 0 })
      lines.push(depth === 0 ? line : `${'    '.repeat(depth)}└ ${line}${status}`)
      for (const k of openChildren(c, open)) walk(k, depth + 1, c.status)
    }
    for (const c of col) walk(c, 0, null)
  }
  return lines.join('\n')
}

// ---- /board filters: status letter and/or whose (owner request 2026-09-24) ----
//
// "/board w", "/board p me", "/board marveen": short enough to type on a phone.
// The main agent's name is NOT hard-coded: its aliases come from BOT_NAME and
// MAIN_AGENT_ID ("Marveen TEST" / "marveen-test" on the test instance), and the
// assignee field is free text ("Marveen" and "marveen" on the same live board),
// so every name match is case-insensitive.

const STATUS_ALIASES: Record<string, KanbanCard['status']> = {
  w: 'waiting', waiting: 'waiting', p: 'planned', planned: 'planned',
  i: 'in_progress', in_progress: 'in_progress', t: 'testing', testing: 'testing',
  d: 'done', done: 'done',
}

export function botAliases(botName: string = BOT_NAME, agentId: string = MAIN_AGENT_ID): Set<string> {
  const n = botName.trim().toLocaleLowerCase('hu')
  return new Set([n, n.split(/\s+/)[0], agentId.toLocaleLowerCase('hu'), 'bot'].filter(Boolean))
}

// The bot's name as the owner types it: the first word of BOT_NAME, lowercase.
export function botHandle(botName: string = BOT_NAME): string {
  return botName.trim().split(/\s+/)[0].toLocaleLowerCase('hu') || 'bot'
}

export type BoardWho = { kind: 'me' } | { kind: 'bot' } | { kind: 'none' } | { kind: 'name'; name: string }
export interface BoardFilter { status: KanbanCard['status'] | null; who: BoardWho | null }

export function parseBoardFilter(args: string[], aliases: Set<string> = botAliases(), lang: CommandLang = commandLang()): BoardFilter | string {
  const f: BoardFilter = { status: null, who: null }
  for (const raw of args) {
    const a = raw.trim().toLocaleLowerCase('hu')
    const st = STATUS_ALIASES[a]
    if (st) {
      if (f.status) return B.twiceColumn[lang](raw)
      f.status = st
      continue
    }
    if (f.who) return B.twiceWho[lang](raw)
    f.who = a === 'me' ? { kind: 'me' } : a === '-' ? { kind: 'none' } : aliases.has(a) ? { kind: 'bot' } : { kind: 'name', name: a }
  }
  return f
}

function whoMatches(c: KanbanCard, who: BoardWho, owner: string, aliases: Set<string>): boolean {
  const a = (c.assignee ?? '').trim().toLocaleLowerCase('hu')
  if (who.kind === 'none') return a === ''
  if (who.kind === 'me') return isOwner(c.assignee, owner)
  if (who.kind === 'bot') return a !== '' && (aliases.has(a) || aliases.has(a.split(/\s+/)[0]))
  return a === who.name
}

function whoLabel(who: BoardWho, owner: string, handle: string, lang: CommandLang): string {
  if (who.kind === 'me') return owner
  if (who.kind === 'bot') return handle
  if (who.kind === 'none') return B.unassigned[lang]
  return who.name
}

// The compact footer; the full explanation is /board ? (owner feedback: the
// switch list at the bottom was dense and hard to read).
export function boardHints(lang: CommandLang = commandLang()): string {
  return B.hints[lang]
}

// "Marveennél", "Edithnél", "Samunál": -nál/-nél by the last vowel (the name
// comes from BOT_NAME, so it cannot be spelled out once).
export function nalNel(name: string): string {
  const v = name.toLocaleLowerCase('hu').match(/[aáeéiíoóöőuúüű]/g)
  const last = v ? v[v.length - 1] : 'e'
  return `${name}${'aáoóuú'.includes(last) ? 'nál' : 'nél'}`
}

export function boardHelpText(handle: string = botHandle(), lang: CommandLang = commandLang()): string {
  const Name = `${handle[0].toUpperCase()}${handle.slice(1)}`
  return boardHelpLines(lang, handle, Name).join('\n')
}

// A filtered view: matching cards by column; a matching child sits under its
// matching parent, else stands alone with its ↑mark.
export function boardFilterText(cards: KanbanCard[], f: BoardFilter, owner: string = OWNER_NAME, aliases: Set<string> = botAliases(), handle: string = botHandle(), lang: CommandLang = commandLang()): string {
  const live = cards.filter(c => c.archived_at === null)
  const byId = new Map(cards.map(c => [c.id, c]))
  const match = live.filter(c =>
    (f.status ? c.status === f.status : c.status !== 'done')
    && (f.who ? whoMatches(c, f.who, owner, aliases) : true))
  const ids = new Set(match.map(c => c.id))
  const roots = match.filter(c => !c.parent_id || !ids.has(c.parent_id))
  const title = [f.status ? f.status.toUpperCase() : B.open[lang], f.who ? whoLabel(f.who, owner, handle, lang) : null].filter(Boolean).join(' · ')
  const lines = [`${title} (${match.length})`]
  if (f.status === 'done') lines.push(B.doneOnly[lang])
  if (match.length === 0) lines.push(B.none[lang])
  const statuses = f.status ? [f.status] : STATUSES.filter(x => x !== 'done')
  for (const st of statuses) {
    const col = roots.filter(c => c.status === st)
    if (col.length === 0) continue
    if (!f.status) lines.push('', `${st.toUpperCase()} (${col.length})`)
    const walk = (c: KanbanCard, depth: number, parentStatus: string | null) => {
      const status = parentStatus !== null && c.status !== parentStatus ? ` (${c.status})` : ''
      const line = cardLine(c, owner, byId, { parentMark: depth === 0 })
      lines.push(depth === 0 ? line : `${'    '.repeat(depth)}└ ${line}${status}`)
      for (const k of match.filter(x => x.parent_id === c.id)) walk(k, depth + 1, c.status)
    }
    for (const c of col) walk(c, 0, null)
  }
  return lines.join('\n')
}

export function findCard(ref: string, cards: () => KanbanCard[] = listKanbanCards): KanbanCard | undefined {
  const r = ref.trim()
  if (/^#?\d+$/.test(r)) {
    const seq = Number(r.replace('#', ''))
    return cards().find(c => c.seq === seq)
  }
  return getKanbanCard(r) ?? cards().find(c => c.id.startsWith(r.toLowerCase()))
}

export function cardDetailText(card: KanbanCard, cards: KanbanCard[] = listKanbanCards(), owner: string = OWNER_NAME, lang: CommandLang = commandLang()): string {
  const comments = getKanbanComments(card.id)
  const byId = new Map(cards.map(c => [c.id, c]))
  const parent = card.parent_id ? byId.get(card.parent_id) : undefined
  const kids = cards.filter(c => c.parent_id === card.id && c.archived_at === null)
  const openKids = kids.filter(c => c.status !== 'done')
  const lines = [
    `${seqOf(card)}) ${card.title}`,
    `${card.status} · ${card.assignee ?? B.noAssignee[lang]} · ${card.priority}${card.archived_at ? B.archived[lang] : ''}`,
    B.createdUpdated[lang](formatDayClock(card.created_at * 1000, undefined, lang), formatDayClock(card.updated_at * 1000, undefined, lang)),
  ]
  if (parent) lines.push(`${B.parent[lang]}: ${seqOf(parent)}) ${clip(parent.title, TITLE_MAX)}`)
  if (kids.length > 0) {
    lines.push('', B.subtasksHead[lang](openKids.length, kids.length - openKids.length))
    for (const k of openKids) lines.push(`${cardLine(k, owner, byId, { parentMark: false })} · ${k.status}`)
  }
  lines.push('', clip(card.description ?? B.noDescription[lang], 800), '', B.comments[lang](comments.length))
  if (comments.length === 0) lines.push(B.none[lang])
  for (const c of comments.slice(-10)) lines.push(`- ${formatDayClock(c.created_at * 1000, undefined, lang)} ${c.author}: ${clip(c.content, 300)}`)
  if (comments.length > 10) lines.push(B.last10[lang](comments.length))
  lines.push('', `${B.cardId[lang]}: ${card.id}`)
  return lines.join('\n')
}

// ---- /commands --------------------------------------------------------------

export function customCommandsText(lang: CommandLang = commandLang()): string {
  const custom = listCommands().filter(e => e.source === 'custom')
  const invalid = listInvalidCustomCommands()
  const lines = [B.customHead[lang]]
  if (custom.length === 0) lines.push(B.none[lang])
  for (const e of custom) lines.push(`${e.usage ?? `/${e.name}`}: ${e.description}`)
  lines.push('', B.invalidHead[lang])
  if (invalid.length === 0) lines.push(B.none[lang])
  for (const i of invalid) lines.push(`/${i.name}: ${i.reason}`)
  return lines.join('\n')
}

// ---- registration -----------------------------------------------------------

function parseIndex(arg: string | undefined): number | null {
  if (!arg || !/^\d{1,4}$/.test(arg)) return null
  const n = Number(arg)
  return n >= 1 ? n : null
}

const reply = (ctx: CommandContext, text: string) => ctx.reply(text)

export function registerBuiltinCommands(): void {
  // The descriptions and usages are read once, here: a language switch takes a dashboard restart, as before.
  const lang = commandLang()
  // OLVAS
  // "/help ?" is the help itself (owner, 2026-09-24).
  registerCommand({ name: 'help', kind: 'read', description: R.help[lang], help: channel => renderHelp(channel), run: ctx => reply(ctx, renderHelp(ctx.channel)) })
  registerCommand({ name: 'status', kind: 'read', description: R.status[lang], run: async ctx => reply(ctx, await statusText(ctx.channel)) })
  registerCommand({ name: 'queue', kind: 'read', description: R.queue[lang], run: ctx => reply(ctx, formatBlocks(collectQueue(ctx.now))) })
  registerCommand({
    name: 'runs', kind: 'read', usage: '/runs [<n>]', description: R.runs[lang],
    run: (ctx, args) => {
      const v = collectRuns(ctx.now)
      if (args.length === 0) return reply(ctx, formatRunsList(v, ctx.now))
      const n = parseIndex(args[0])
      return reply(ctx, n === null ? R.runsUsage[commandLang()] : formatRunDetail(v, n, ctx.now))
    },
  })
  registerCommand({
    name: 'jobs', kind: 'read', usage: R.jobsUsage[lang], description: R.jobs[lang],
    run: (ctx, args) => {
      const tasks = listScheduledTasks()
      if (args.length === 0) return reply(ctx, jobsListText(tasks))
      const t = tasks.find(x => x.name === args[0]) ?? tasks.find(x => x.name.toLowerCase() === args[0].toLowerCase())
      return reply(ctx, t ? jobDetailText(t) : R.noSuchJob[commandLang()](args[0]))
    },
  })
  registerCommand({
    name: 'approvals', kind: 'read', usage: '/approvals [<n>]', description: R.approvals[lang],
    run: (ctx, args) => {
      if (args.length === 0) return reply(ctx, approvalsListText(ctx.now))
      const n = parseIndex(args[0])
      return reply(ctx, n === null ? R.approvalsUsage[commandLang()] : approvalDetailText(n, ctx.now))
    },
  })
  registerCommand({ name: 'model', kind: 'read', description: R.model[lang], help: () => modelHelpText(), run: ctx => reply(ctx, modelSummary(modelSummaryInput(ctx.now))) })
  registerCommand({
    name: 'model', kind: 'read', usage: '/model details', description: R.modelDetails[lang],
    matches: args => args[0]?.toLowerCase() === 'details',
    run: ctx => reply(ctx, modelStatusText()),
  })
  registerCommand({ name: 'context', kind: 'read', description: R.context[lang], run: ctx => reply(ctx, contextStatusText(ctx.now)) })
  registerCommand({
    name: 'usage', kind: 'read', usage: R.usageUsage[lang], description: R.usage[lang],
    run: (ctx, args) => reply(ctx, args.length === 0 ? usageText(ctx.now) : usageDayText(args[0], ctx.now)),
  })
  registerCommand({
    name: 'board', kind: 'read', usage: R.boardUsage[lang](botHandle()),
    description: R.board[lang](botHandle()),
    help: () => boardHelpText(),
    run: (ctx, args) => {
      if (args.length === 0) return reply(ctx, boardText(listKanbanCards()))
      if (args.length === 1 && ['all', 'a'].includes(args[0].toLowerCase())) return reply(ctx, boardAllText(listKanbanCards()))
      if (args.length === 1 && /^#?\d+$/.test(args[0].trim())) {
        const card = findCard(args[0])
        return reply(ctx, card ? cardDetailText(card) : R.noSuchCard[commandLang()](args[0]))
      }
      if (args.length > 2) return reply(ctx, R.boardReadOnly[commandLang()](boardHints()))
      const f = parseBoardFilter(args)
      if (typeof f === 'string') return reply(ctx, `${f} ${boardHints()}`)
      // exactly an 8-char hex id still opens the card (a short name like
      // "ada" must not prefix-match an id)
      if (args.length === 1 && /^[0-9a-f]{8}$/i.test(args[0].trim())) {
        const card = findCard(args[0])
        if (card) return reply(ctx, cardDetailText(card))
      }
      return reply(ctx, boardFilterText(listKanbanCards(), f))
    },
  })
  registerCommand({ name: 'commands', kind: 'read', description: R.commands[lang], run: ctx => reply(ctx, customCommandsText()) })
  // Owner request 2026-11-15: the Discord channel's switches, read-only. Discord only: on Telegram (and on an install
  // without Discord) /options is not a command, not in /help or the menu, and goes to the model as it did before.
  registerCommand({
    name: 'options', kind: 'read', description: R.options[lang],
    channels: ['discord'], run: ctx => reply(ctx, discordOptionsText()),
  })

  // ÍR, megerősítés nélkül (CMD920 3.3, 3.4). /new and /clear are shipped
  // as default CUSTOM commands (custom-commands.ts DEFAULT_COMMANDS).
  registerModelWriteCommands()
  registerCommand({
    name: 'context', kind: 'write', usage: '/context clear', description: R.contextClear[lang],
    matches: args => args[0]?.toLowerCase() === 'clear',
    touches: ['context'],
    run: async ctx => { const r = await contextClear(ctx.now); await ctx.reply(withRetry('/context clear', { ok: r.cleared, text: r.text, busy: r.busy }, ctx)) },
  })

  // KILLSWITCH1022: the red button from the owner's phone. /stop pulls the brake
  // (freeze: tool calls denied, loops paused, sessions kept); it is a write, so the
  // owner-chat and inbound-evidence gates of dispatchForChat apply. Lifting it is
  // NOT a command: this path runs on the shared token, and the unfreeze takes the
  // owner's login (POST /api/fleet/unfreeze, the #2163 predicate). /resume says so.
  registerCommand({
    name: 'stop', kind: 'write', usage: R.stopUsage[lang], description: R.stop[lang],
    run: async (ctx, args) => {
      const now = commandLang()
      const reason = args.join(' ').trim()
      if (!reason) return reply(ctx, R.stopNoReason[now])
      if (reason.length > FLEET_REASON_MAX) return reply(ctx, R.stopTooLong[now](FLEET_REASON_MAX))
      const state = await pullFleetBrake('freeze', reason, 'owner-command')
      return reply(ctx, R.stopped[now](state.mode === 'stop', state.reason))
    },
  })
  registerCommand({
    name: 'resume', kind: 'read', description: R.resume[lang],
    run: ctx => {
      const now = commandLang()
      const st = readFleetFreeze()
      if (!st) return reply(ctx, R.notFrozen[now])
      return reply(ctx, R.frozen[now](st.mode === 'stop', st.by, st.reason, ctx.channel === 'gromzo'))
    },
  })

  // ÍR, megerősítéssel: planned until after the stabilization (CMD920 2.).
  registerCommand({ name: 'runs', kind: 'write', confirm: true, planned: true, usage: '/runs stop <nonce>', description: R.runsStop[lang], matches: args => args[0]?.toLowerCase() === 'stop' })
  registerCommand({
    name: 'jobs', kind: 'write', confirm: true, planned: true, usage: R.jobsWriteUsage[lang], description: R.jobsWrite[lang],
    matches: args => args.length >= 2 && ['on', 'off', 'run', 'skip'].includes(args[1].toLowerCase()),
  })
  registerCommand({
    name: 'approvals', kind: 'write', confirm: true, planned: true, usage: '/approvals <n> approve|reject|renew <nonce>', description: R.approvalsWrite[lang],
    matches: args => args.length >= 2 && ['approve', 'reject', 'renew'].includes(args[1].toLowerCase()),
  })
}
