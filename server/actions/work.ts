import { store } from '../store.ts'
import * as persist from '../db/persist.ts'
import { defaultRole, isExternalAgentName, roleByAgentName } from '../../shared/agents.ts'
import { runnerKey, type RunnerPick } from '../../shared/agentRunner.ts'
import { tasksNow, feedbackNow, onTasks } from './taskLog.ts'
import { canvasRoster, addressee, stageAgent } from './routing.ts'
import { feedbackRunner, feedbackFor, awaitingOwner } from './feedback.ts'
import { isOutsideCard } from './cards.ts'
import { loadedComments } from './commentLog.ts'

/** Distinct resident agents with work waiting, in the order work arrived. */
function pendingWorkAgentsNow(canvasId: string): string[] {
  const names: string[] = []
  const add = (name: string) => {
    if (!names.includes(name)) names.push(name)
  }
  const roster = canvasRoster(canvasId)
  /* oldest first so a queue is worked in the order humans filled it */
  for (const card of [...tasksNow(canvasId)].reverse()) {
    if (card.queuedBy && !card.agentName && !card.failedAt && !card.endedAt && !isOutsideCard(card))
      add(stageAgent(card, roster))
  }
  const now = Date.now()
  for (const f of [...feedbackNow(canvasId)].reverse()) {
    /* feedback still waiting for the outside agent whose work it is about is
       no resident's yet: addTaskFeedback wakes them when the wait is over */
    if (!f.deliveredAt && !f.failedAt && !awaitingOwner(f, now))
      add(addressee(f.targetAgent, roster) ?? defaultRole(roster).name)
  }
  for (const c of [...loadedComments(canvasId)].reverse()) {
    if (c.forAgent && !c.claimedBy && !c.failedAt && !c.resolvedAt)
      add(addressee(c.targetAgent, roster) ?? defaultRole(roster).name)
  }
  /* an external agent's work goes out on webhooks; no resident runs it */
  return names.filter((name) => !isExternalAgentName(name, roster))
}

/** Of these canvases, the ones where a resident agent may find work: a card, feedback or an agent
 *  comment waiting in the table, or work in memory. Asked without opening them. */
export async function canvasesWithWaitingWork(canvasIds: readonly string[]): Promise<string[]> {
  const waiting = await Promise.all([
    persist.canvasesWithWaitingCards(canvasIds),
    persist.canvasesWithWaitingFeedback(canvasIds),
    persist.canvasesWithWaitingComments(canvasIds),
  ])
  /* a canvas not in memory has nothing waiting there: it leaves memory only once its writes landed */
  return canvasIds.filter(
    (id) => waiting.some((set) => set.has(id)) || (!!store.canvasIfLoaded(id) && pendingWorkAgentsNow(id).length > 0),
  )
}

/** The oldest claimable item's requester and the connection it asked for. */
export interface NextWork {
  /** '' when the item predates per-user attribution */
  payer: string
  /** the card's pick; absent (and `key` '') for work on the Settings default */
  runner?: RunnerPick
  /** `payer` and the pick together: what one run claims, and what a sweep skips */
  key: string
}

export function workKey(payer: string, runner: RunnerPick | undefined): string {
  return `${payer}\n${runnerKey(runner)}`
}

/**
 * Who pays for the next run, and on what: the account behind the OLDEST piece
 * of work this agent can claim, and the connection that work asked for. A run
 * bills exactly one person and calls one model, so the queue is worked one
 * requester and one connection at a time rather than sweeping several
 * people's work into a single model call on whichever account happened to
 * be found first.
 *
 * `payer` is '' when the oldest item predates per-user attribution (the
 * caller falls back to the canvas owner); the result is undefined when
 * nothing is claimable. `skip` holds work keys already found to have no
 * usable model this sweep, so one stalled requester never blocks everyone
 * behind them.
 */
function nextWorkNow(canvasId: string, agentName: string, skip?: ReadonlySet<string>): NextWork | undefined {
  return oldestWork(canvasId, agentName, (work) => !!skip?.has(work.key))
}

/** The oldest claimable work the predicate does not pass over. */
function oldestWork(canvasId: string, agentName: string, passOver: (work: NextWork) => boolean): NextWork | undefined {
  let oldest: { at: number; work: NextWork } | undefined
  const consider = (at: number, userId: string | undefined, runner: RunnerPick | undefined) => {
    const payer = userId ?? ''
    const key = workKey(payer, runner)
    if (passOver({ payer, key })) return
    if (!oldest || at < oldest.at) oldest = { at, work: { payer, ...(runner ? { runner } : {}), key } }
  }
  const roster = canvasRoster(canvasId)
  for (const card of tasksNow(canvasId)) {
    if (
      card.queuedBy &&
      !card.agentName &&
      !card.failedAt &&
      !card.endedAt &&
      !isOutsideCard(card) &&
      stageAgent(card, roster) === agentName
    ) {
      consider(card.startedAt, card.queuedByUserId, card.runner)
    }
  }
  for (const c of loadedComments(canvasId)) {
    if (
      c.forAgent &&
      !c.claimedBy &&
      !c.failedAt &&
      !c.resolvedAt &&
      (addressee(c.targetAgent, roster) ?? defaultRole(roster).name) === agentName
    ) {
      consider(c.at, c.fromUserId, undefined)
    }
  }
  const now = Date.now()
  for (const f of feedbackNow(canvasId)) {
    if (!f.deliveredAt && !f.failedAt && feedbackFor(f, { name: agentName }, roster, now)) {
      consider(f.at, f.fromUserId, feedbackRunner(f))
    }
  }
  return oldest?.work
}

/** The requester behind the oldest work, for callers that bill but do not
 *  run; `skip` holds requesters (not work keys) who cannot pay. */
function nextWorkPayerNow(canvasId: string, agentName: string, skip?: ReadonlySet<string>): string | undefined {
  return oldestWork(canvasId, agentName, (work) => !!skip?.has(work.payer))?.payer
}

export const pendingWorkAgents = onTasks(pendingWorkAgentsNow)
export const nextWork = onTasks(nextWorkNow)
export const nextWorkPayer = onTasks(nextWorkPayerNow)

/** Waiting work that no one will ever take, because it lands on an agent
 *  handled outside Doop: a card at such an agent's stage (one made for the
 *  default, by an integration, before the agent became the default), feedback
 *  for it, and an @mention of an agent since switched off or removed that now
 *  falls to an external default. Comments that @mention the external agent
 *  itself are not here: those are handed to it on the webhooks. The resident
 *  fails these with the reason, so they do not sit queued for good. */
export interface StuckWork {
  cards: { id: string; reason: string }[]
  feedback: { id: string; reason: string }[]
  comments: { id: string; reason: string }[]
}

function externalStuckWorkNow(canvasId: string): StuckWork {
  const stuck: StuckWork = { cards: [], feedback: [], comments: [] }
  const roster = canvasRoster(canvasId)
  if (!roster.some((role) => role.external)) return stuck
  const outside = (name: string) => isExternalAgentName(name, roster)
  for (const card of tasksNow(canvasId)) {
    if (!card.queuedBy || card.agentName || card.failedAt || card.endedAt || isOutsideCard(card)) continue
    const agent = stageAgent(card, roster)
    if (outside(agent))
      stuck.cards.push({ id: card.id, reason: `${agent} works outside Doop and takes no cards: ask it in a comment.` })
  }
  const now = Date.now()
  for (const f of feedbackNow(canvasId)) {
    if (f.deliveredAt || f.failedAt || awaitingOwner(f, now)) continue
    const agent = addressee(f.targetAgent, roster) ?? defaultRole(roster).name
    if (outside(agent)) stuck.feedback.push({ id: f.id, reason: `${agent} works outside Doop: ask it in a comment.` })
  }
  for (const c of loadedComments(canvasId)) {
    if (!c.forAgent || c.claimedBy || c.failedAt || c.resolvedAt || !c.targetAgent) continue
    if (roleByAgentName(c.targetAgent, roster)) continue
    if (outside(defaultRole(roster).name))
      stuck.comments.push({ id: c.id, reason: `${c.targetAgent} is no longer on the team: mention another agent.` })
  }
  return stuck
}

export const externalStuckWork = onTasks(externalStuckWorkNow)
