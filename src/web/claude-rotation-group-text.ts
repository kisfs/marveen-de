// QUOTAROTGROUP1223: what the owner reads about a group switch. One message per move or reason, in plain words: how many
// agents went where, who did not and why, and what can be done. Pure; the backend sends it.
import type { GroupReport } from '../claude-plan-group-executor.js'

type Lang = 'hu' | 'en' | 'de'
interface TextDeps {
  planLabel: (planId: string) => string
  /** HH:MM in the box's zone. */
  clock: (ms: number) => string
}

/** The executor's own reasons, in the owner's words; anything else is an error text and stays as it is. */
function reasonText(why: string, lang: Lang): string {
  if (lang === 'de') return reasonTextDe(why)
  const hu = lang === 'hu'
  if (why.startsWith('taken:')) return hu ? `a célcsomagra közben más került: ${why.slice(6)}` : `somebody else got onto the target meanwhile: ${why.slice(6)}`
  if (why.startsWith('main:')) return hu ? `a fő ügynök váltása nem sikerült: ${why.slice(5)}` : `the main agent's switch failed: ${why.slice(5)}`
  switch (why) {
    case 'target-full': return hu ? 'a célcsomag közben maga is megtelt' : 'the target itself filled up meanwhile'
    case 'plan-gone': return hu ? 'az egyik csomag közben kikerült a listából' : 'one of the plans is no longer registered'
    case 'two-failures': return hu ? 'két ügynök egymás után nem indult el rajta' : 'two agents in a row did not come up on it'
    case 'did not come up on it, back on the old plan': return hu ? 'nem indult el rajta, visszakerült a régi csomagjára' : 'did not come up on it, back on its old plan'
    case 'nobody-could-switch': return hu ? 'egyik ügynök sem tudott váltani' : 'none of the agents could switch'
    case 'its plan was changed by hand': return hu ? 'kézzel átállították' : 'set by hand meanwhile'
    case 'not running': return hu ? 'nem fut' : 'not running'
    case 'left the switch earlier': return hu ? 'korábban kimaradt' : 'left out earlier'
    default: return why
  }
}

/** LANGDESYNC1225: reasonText's German twin. */
function reasonTextDe(why: string): string {
  if (why.startsWith('taken:')) return `inzwischen ist jemand anderes auf dem Zielplan: ${why.slice(6)}`
  if (why.startsWith('main:')) return `der Wechsel des Hauptagenten ist fehlgeschlagen: ${why.slice(5)}`
  switch (why) {
    case 'target-full': return 'der Zielplan ist inzwischen selbst voll'
    case 'plan-gone': return 'einer der Pläne ist inzwischen nicht mehr registriert'
    case 'two-failures': return 'zwei Agenten nacheinander sind darauf nicht gestartet'
    case 'did not come up on it, back on the old plan': return 'ist darauf nicht gestartet, läuft wieder auf dem alten Plan'
    case 'nobody-could-switch': return 'keiner der Agenten konnte wechseln'
    case 'its plan was changed by hand': return 'inzwischen von Hand umgestellt'
    case 'not running': return 'läuft nicht'
    case 'left the switch earlier': return 'schon vorher ausgelassen'
    default: return why
  }
}

/** LANGDESYNC1225: groupReportText's German twin, the same parts in the same order. */
function groupReportTextDe(r: GroupReport, deps: TextDeps & { mainAgentId: string }): string {
  const from = deps.planLabel(r.from)
  const target = deps.planLabel(r.target)
  const names = (xs: string[]) => xs.join(', ')
  const parts: string[] = []
  const probes = r.outcome === 'probe-failed' ? r.probes ?? [] : []
  if (r.outcome === 'probe-failed') {
    const until = deps.clock(r.leftOutUntil ?? 0)
    parts.push(`Der gemeinsame Claude-Planwechsel wurde angehalten, auf ${target} nicht gestartet: ${probes.map((p) => `${p.agent} (${p.error})`).join(', ')}. Die Gruppe bleibt auf ${from}, und ${target} wird bis ${until} ausgelassen.`)
    for (const p of probes) {
      if (p.restored === 'yes') parts.push(`${p.agent} läuft wieder auf dem alten Plan.`)
      if (p.restored === 'no') parts.push(`${p.agent} ließ sich NICHT auf den alten Plan zurücksetzen, bitte prüfen.`)
      if (p.restored === 'changed') parts.push(`Den Plan von ${p.agent} hat inzwischen jemand von Hand geändert, diese Einstellung bleibt.`)
    }
  } else if (r.outcome === 'done') {
    parts.push(`Gemeinsamer Claude-Planwechsel: ${from} -> ${target}. Gewechselte Agenten: ${r.moved.length}.`)
    if (r.stayed.length) parts.push(`Geblieben: ${names(r.stayed)}.`)
  } else {
    const why = r.outcome === 'expired' ? 'die Zeit ist abgelaufen' : reasonTextDe(r.why ?? '')
    parts.push(`Der gemeinsame Claude-Planwechsel wurde abgebrochen (${why}): ${from} -> ${target}. Gewechselt: ${names(r.moved) || 'niemand'}. Geblieben: ${names(r.stayed) || 'niemand'}.`)
  }
  const told = (agent: string) => probes.some((p) => p.agent === agent)
  const failed = r.failed.filter((n) => !told(n))
  const dropped = r.dropped.filter((d) => !told(d.agent))
  if (failed.length) parts.push(`Auf dem neuen Plan nicht gestartet, bitte prüfen: ${names(failed)}.`)
  if (dropped.length) parts.push(`Ausgelassen: ${dropped.map((d) => `${d.agent} (${reasonTextDe(d.why)})`).join(', ')}.`)
  if (r.mainNext) parts.push('Die Sitzung des Hauptagenten startet jetzt neu.')
  return parts.join(' ')
}

export function groupReportText(r: GroupReport, lang: Lang, deps: TextDeps & { mainAgentId: string }): string {
  if (lang === 'de') return groupReportTextDe(r, deps)
  const hu = lang === 'hu'
  const from = deps.planLabel(r.from)
  const target = deps.planLabel(r.target)
  const names = (xs: string[]) => xs.join(', ')
  const parts: string[] = []
  const probes = r.outcome === 'probe-failed' ? r.probes ?? [] : []
  if (r.outcome === 'probe-failed') {
    const who = probes.map((p) => `${p.agent} (${p.error})`).join(', ')
    const until = deps.clock(r.leftOutUntil ?? 0)
    parts.push(hu
      ? `A közös Claude-plan váltás megállt, nem indult el a(z) ${target} csomagon: ${who}. A csoport a(z) ${from} csomagon maradt, a(z) ${target} ${until}-ig kimarad.`
      : `The shared Claude plan switch stopped, did not come up on ${target}: ${who}. The group stays on ${from}, and ${target} is left out until ${until}.`)
    for (const p of probes) {
      if (p.restored === 'yes') parts.push(hu ? `${p.agent} visszakerült a régi csomagjára.` : `${p.agent} is back on its old plan.`)
      if (p.restored === 'no') parts.push(hu ? `${p.agent} visszaállítása NEM sikerült, beavatkozás kell.` : `Putting ${p.agent} back FAILED, it needs a look.`)
      if (p.restored === 'changed') parts.push(hu ? `${p.agent} csomagját közben kézzel átállították, ahhoz nem nyúltam.` : `The plan of ${p.agent} was set by hand meanwhile and was left alone.`)
    }
  } else if (r.outcome === 'done') {
    parts.push(hu
      ? `Közös Claude-plan váltás: ${from} -> ${target}. Átállt: ${r.moved.length} ügynök.`
      : `Shared Claude plan switch: ${from} -> ${target}. Agents switched: ${r.moved.length}.`)
    if (r.stayed.length) parts.push(hu ? `Maradt: ${names(r.stayed)}.` : `Stayed: ${names(r.stayed)}.`)
  } else {
    const why = r.outcome === 'expired' ? (hu ? 'lejárt az ideje' : 'it ran out of time') : reasonText(r.why ?? '', lang)
    parts.push(hu
      ? `A közös Claude-plan váltás félbemaradt (${why}): ${from} -> ${target}. Átállt: ${names(r.moved) || 'senki'}. Maradt: ${names(r.stayed) || 'senki'}.`
      : `The shared Claude plan switch was cut short (${why}): ${from} -> ${target}. Switched: ${names(r.moved) || 'nobody'}. Stayed: ${names(r.stayed) || 'nobody'}.`)
  }
  // The failed probes are told above already.
  const told = (agent: string) => probes.some((p) => p.agent === agent)
  const failed = r.failed.filter((n) => !told(n))
  const dropped = r.dropped.filter((d) => !told(d.agent))
  if (failed.length) parts.push(hu ? `Nem indult el az új csomagon, beavatkozás kell: ${names(failed)}.` : `Did not come up on the new plan, needs a look: ${names(failed)}.`)
  if (dropped.length) {
    const list = dropped.map((d) => `${d.agent} (${reasonText(d.why, lang)})`).join(', ')
    parts.push(hu ? `Kimaradt: ${list}.` : `Left out: ${list}.`)
  }
  if (r.mainNext) parts.push(hu ? 'A fő munkamenet most újraindul.' : 'The main session restarts now.')
  return parts.join(' ')
}

/** The text for a GROUP_NO_ALTERNATIVE line, and the reason it is told only once for. */
export function groupNoAlternativeText(line: string, lang: Lang, deps: TextDeps & { field: (line: string, key: string) => string }): { text: string; reason: string } {
  const hu = lang === 'hu'
  const f = (k: string) => deps.field(line, k)
  const listOf = (k: string) => (f(k) === '-' ? [] : f(k).split(','))
  const spent = f('spent') === 'yes'
  const failed = listOf('failed').map((x) => { const [id, until] = x.split(':'); return { id, until: Number(until) } })
  const unreadable = listOf('unreadable')
  const count = listOf('members').length + (f('main') === 'yes' ? 1 : 0)
  const reason = [spent ? 'spent' : 'full', failed.map((t) => t.id).sort().join(','), [...unreadable].sort().join(',')].join('|')
  if (lang === 'de') {
    const de = [`${count} Agenten teilen sich den Claude-Plan ${f('currentLabel')}, er steht bei ${f('currentPct')} % (${f('trigger')}, wird in ${f('resetsInMin')} Min. zurückgesetzt), und derzeit kann kein Plan die ganze Gruppe übernehmen.`]
    if (spent) de.push('Der Plan ist aufgebraucht, diese Agenten können also gerade nicht arbeiten.')
    for (const t of failed) de.push(`${deps.planLabel(t.id)} wird bis ${deps.clock(t.until)} ausgelassen, weil der letzte Versuch darauf fehlgeschlagen ist.`)
    if (unreadable.length) de.push(`Nicht lesbare Agenten-Einstellungen: ${unreadable.join(', ')}. Bis das behoben ist, wechselt die Gruppe nicht, weil nicht zu sehen ist, welcher Plan belegt ist.`)
    de.push('Von Hand lassen sich die Agenten auch jetzt umstellen.')
    return { text: de.join(' '), reason }
  }
  const parts = [hu
    ? `A(z) ${f('currentLabel')} Claude-planen ${count} ügynök fut közösen, ${f('currentPct')}%-on áll (${f('trigger')}, reset ${f('resetsInMin')} perc múlva), és most nincs csomag, amelyik az egész csoportot átveheti.`
    : `${count} agents share the Claude plan ${f('currentLabel')}, which is at ${f('currentPct')}% (${f('trigger')}, resets in ${f('resetsInMin')} min), and no plan can take the whole group now.`]
  if (spent) parts.push(hu ? 'A csomag elfogyott, ezek az ügynökök most nem tudnak dolgozni.' : 'The plan is used up, so these agents cannot work now.')
  for (const t of failed) {
    parts.push(hu
      ? `A(z) ${deps.planLabel(t.id)} ${deps.clock(t.until)}-ig kimarad, mert az előző próba nem sikerült rajta.`
      : `${deps.planLabel(t.id)} is left out until ${deps.clock(t.until)}, because the last try on it failed.`)
  }
  if (unreadable.length) {
    parts.push(hu
      ? `Nem olvasható az ügynök beállítása: ${unreadable.join(', ')}. Amíg ezt ki nem javítják, a csoport nem vált, mert nem látszik, melyik csomag foglalt.`
      : `The agent config cannot be read: ${unreadable.join(', ')}. Until that is fixed the group does not switch, because it cannot see which plan is taken.`)
  }
  parts.push(hu ? 'Kézzel ilyenkor is át lehet állítani az ügynököket.' : 'The agents can still be switched by hand.')
  return { text: parts.join(' '), reason }
}
