import { and, count, desc, eq, ilike, inArray, isNotNull, isNull, lt, or, type SQL } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import { db } from './db/index.ts'
import { agentFeedback } from './db/schema.ts'
import * as authSchema from './db/auth-schema.ts'
import { capture } from './analytics.ts'
import { agentReport } from './glassray.ts'
import {
  MAX_AGENT_FEEDBACK_CHARS,
  type AgentFeedbackCategory,
  type AgentFeedbackCloseReason,
  type AgentFeedbackCounts,
  type AgentFeedbackKind,
  type AgentFeedbackReport,
  type AgentFeedbackSource,
  type AgentFeedbackState,
} from '../shared/agentFeedback.ts'
import { rateLimiter } from './rateLimit.ts'

/**
 * Agents talking to the Doop team. Issues (report_issue) are where Doop got
 * in their way: a tool that failed or misbehaved, a guide that left them
 * guessing, a capability they needed and did not have. Feedback
 * (share_feedback) is what they would add or change, or what worked. Stored for the instance admins (GET /api/admin/agent-feedback)
 * and, on the hosted service, sent to PostHog as `agent_feedback_reported`.
 * Every report is also a Glassray signal from the agent (server/glassray.ts),
 * which is where it is read beside what people did with that agent's work.
 */

/** How the person would feel about a report, which Glassray cannot tell from
 *  Doop's own category names: an issue is a problem whatever it is called,
 *  praise is good news, and an idea is neither. The category itself goes to
 *  Glassray as it is, so what Doop's admins and Glassray read is the same word. */
function signalSentiment(kind: AgentFeedbackKind, category: AgentFeedbackCategory) {
  if (kind === 'issue') return 'negative' as const
  return category === 'praise' ? ('positive' as const) : ('neutral' as const)
}

/* an agent stuck in a loop could otherwise report the same failure on every
   turn; issues and feedback share the one budget */
const REPORTS_PER_HOUR = 20
const reports = rateLimiter({ limit: REPORTS_PER_HOUR, windowMs: 60 * 60 * 1000 })

export interface AgentFeedbackInput {
  kind: AgentFeedbackKind
  source: AgentFeedbackSource
  category: AgentFeedbackCategory
  message: string
  tool?: string
  agentName?: string
  client?: string
  canvasId?: string
  userId?: string
}

export type RecordResult = { ok: true; id: string } | { ok: false; error: string }

export async function recordAgentFeedback(input: AgentFeedbackInput): Promise<RecordResult> {
  const message = input.message.trim()
  if (!message) return { ok: false, error: 'message must not be empty' }
  if (message.length > MAX_AGENT_FEEDBACK_CHARS)
    return { ok: false, error: `message is longer than ${MAX_AGENT_FEEDBACK_CHARS} characters` }
  const now = Date.now()
  const limitKey = input.userId ?? `${input.source}:${input.agentName ?? 'anonymous'}`
  if (!reports.take(limitKey, now))
    return { ok: false, error: `feedback limit reached (${REPORTS_PER_HOUR} reports an hour) — carry on with the task` }

  const row = {
    id: nanoid(12),
    at: now,
    kind: input.kind,
    source: input.source,
    category: input.category,
    message,
    tool: input.tool?.trim() || null,
    agentName: input.agentName?.trim() || null,
    client: input.client?.trim() || null,
    canvasId: input.canvasId ?? null,
    userId: input.userId ?? null,
  }
  await db.insert(agentFeedback).values(row)
  agentReport({
    kind: row.category,
    sentiment: signalSentiment(input.kind, row.category),
    message: row.message,
    ...(row.tool ? { tool: row.tool } : {}),
    ...(row.canvasId ? { canvasId: row.canvasId } : {}),
    ...(row.userId ? { userId: row.userId } : {}),
    context: { category: row.category, via: row.source, ...(row.client ? { client: row.client } : {}) },
  })
  if (row.userId) {
    capture(row.userId, 'agent_feedback_reported', {
      feedback_id: row.id,
      kind: row.kind,
      source: row.source,
      category: row.category,
      tool: row.tool,
      agent_name: row.agentName,
      client: row.client,
      canvas_id: row.canvasId,
      message: row.message,
    })
  }
  return { ok: true, id: row.id }
}

const AGENT_FEEDBACK_PAGE_SIZE = 50

export interface AgentFeedbackQuery {
  /** both open and closed reports when absent */
  state?: AgentFeedbackState
  kind?: AgentFeedbackKind
  /** matched against the message, category, tool, agent, client and the account's name or email */
  q?: string
  /** the last report of the previous page: this page starts after it */
  before?: { at: number; id: string }
  limit?: number
}

export interface AgentFeedbackPage {
  reports: AgentFeedbackReport[]
  /** reports matching q, regardless of the state and kind filters and paging */
  counts: AgentFeedbackCounts
  hasMore: boolean
}

function matching(q: string | undefined): SQL | undefined {
  const needle = q?.trim()
  if (!needle) return undefined
  const like = `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
  const accounts = db
    .select({ id: authSchema.user.id })
    .from(authSchema.user)
    .where(or(ilike(authSchema.user.email, like), ilike(authSchema.user.name, like)))
  return or(
    ilike(agentFeedback.message, like),
    ilike(agentFeedback.category, like),
    ilike(agentFeedback.tool, like),
    ilike(agentFeedback.agentName, like),
    ilike(agentFeedback.client, like),
    inArray(agentFeedback.userId, accounts),
  )
}

function inState(state: AgentFeedbackState | undefined): SQL | undefined {
  if (!state) return undefined
  return state === 'open' ? isNull(agentFeedback.closedAt) : isNotNull(agentFeedback.closedAt)
}

/** One page of reports, newest first, for the admin page. */
export async function listAgentFeedback(query: AgentFeedbackQuery = {}): Promise<AgentFeedbackPage> {
  const limit = query.limit ?? AGENT_FEEDBACK_PAGE_SIZE
  const search = matching(query.q)
  const before = query.before
  const where = and(
    search,
    inState(query.state),
    query.kind ? eq(agentFeedback.kind, query.kind) : undefined,
    before
      ? or(lt(agentFeedback.at, before.at), and(eq(agentFeedback.at, before.at), lt(agentFeedback.id, before.id)))
      : undefined,
  )
  const [rows, kinds] = await Promise.all([
    db
      .select()
      .from(agentFeedback)
      .where(where)
      .orderBy(desc(agentFeedback.at), desc(agentFeedback.id))
      .limit(limit + 1),
    db
      .select({ kind: agentFeedback.kind, all: count(), closed: count(agentFeedback.closedAt) })
      .from(agentFeedback)
      .where(search)
      .groupBy(agentFeedback.kind),
  ])
  const counts: AgentFeedbackCounts = { open: { issue: 0, feedback: 0 }, closed: { issue: 0, feedback: 0 } }
  for (const { kind, all, closed } of kinds) {
    if (kind !== 'issue' && kind !== 'feedback') continue
    counts.open[kind] = all - closed
    counts.closed[kind] = closed
  }
  return {
    reports: rows.slice(0, limit).map((r) => ({
      ...r,
      kind: r.kind as AgentFeedbackKind,
      source: r.source as AgentFeedbackSource,
      category: r.category as AgentFeedbackCategory,
      closedReason: r.closedReason as AgentFeedbackCloseReason | null,
    })),
    counts,
    hasMore: rows.length > limit,
  }
}

export async function countOpenAgentFeedback(): Promise<number> {
  const [row] = await db.select({ n: count() }).from(agentFeedback).where(inState('open'))
  return row?.n ?? 0
}

export interface AgentFeedbackClosing {
  reason: AgentFeedbackCloseReason
  note?: string
  /** the instance admin's account */
  closedBy: string
}

/** Closes an open report. One that is closed already keeps its reason and who
 *  closed it: two admins on the same list must not overwrite each other. */
export async function closeAgentFeedback(
  id: string,
  closing: AgentFeedbackClosing,
): Promise<'closed' | 'already_closed' | 'not_found'> {
  const closed = await db
    .update(agentFeedback)
    .set({
      closedAt: Date.now(),
      closedReason: closing.reason,
      closedNote: closing.note?.trim() || null,
      closedBy: closing.closedBy,
    })
    .where(and(eq(agentFeedback.id, id), inState('open')))
    .returning({ id: agentFeedback.id })
  if (closed.length) return 'closed'
  const [existing] = await db.select({ id: agentFeedback.id }).from(agentFeedback).where(eq(agentFeedback.id, id))
  return existing ? 'already_closed' : 'not_found'
}

/** Opens a report again, forgetting how it was closed. `closedAt` is the closing
 *  the admin saw: a newer one by another admin is kept. */
export async function reopenAgentFeedback(
  id: string,
  closedAt: number,
): Promise<'open' | 'closed_again' | 'not_found'> {
  const reopened = await db
    .update(agentFeedback)
    .set({ closedAt: null, closedReason: null, closedNote: null, closedBy: null })
    .where(and(eq(agentFeedback.id, id), eq(agentFeedback.closedAt, closedAt)))
    .returning({ id: agentFeedback.id })
  if (reopened.length) return 'open'
  const [existing] = await db
    .select({ closedAt: agentFeedback.closedAt })
    .from(agentFeedback)
    .where(eq(agentFeedback.id, id))
  if (!existing) return 'not_found'
  return existing.closedAt === null ? 'open' : 'closed_again'
}
