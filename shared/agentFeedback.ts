/** Where an agent struggled with Doop itself (report_issue). */
export const AGENT_ISSUE_CATEGORIES = ['bug', 'tool_error', 'confusing', 'missing_capability', 'other'] as const
/** What an agent would change or keep about Doop (share_feedback). */
export const AGENT_IDEA_CATEGORIES = ['idea', 'improvement', 'praise', 'other'] as const

export type AgentFeedbackKind = 'issue' | 'feedback'
type AgentIssueCategory = (typeof AGENT_ISSUE_CATEGORIES)[number]
type AgentIdeaCategory = (typeof AGENT_IDEA_CATEGORIES)[number]
export type AgentFeedbackCategory = AgentIssueCategory | AgentIdeaCategory

export const MAX_AGENT_FEEDBACK_CHARS = 4000

/** Which kind of agent sent it: one connected over MCP, or a resident Doop Agent run. */
export type AgentFeedbackSource = 'mcp' | 'resident'

/** A report is open until an instance admin closes it, for one of these reasons. */
export const AGENT_FEEDBACK_CLOSE_REASONS = ['fixed', 'already_fixed', 'not_a_bug', 'wont_do'] as const
export type AgentFeedbackCloseReason = (typeof AGENT_FEEDBACK_CLOSE_REASONS)[number]
export type AgentFeedbackState = 'open' | 'closed'

export const MAX_AGENT_FEEDBACK_NOTE_CHARS = 500

/** How many reports there are, by state and kind. */
export type AgentFeedbackCounts = Record<AgentFeedbackState, Record<AgentFeedbackKind, number>>

export interface AgentFeedbackReport {
  id: string
  at: number
  kind: AgentFeedbackKind
  source: AgentFeedbackSource
  category: AgentFeedbackCategory
  message: string
  tool: string | null
  agentName: string | null
  client: string | null
  canvasId: string | null
  userId: string | null
  /** null while the report is open, as are the reason, the note and who closed it */
  closedAt: number | null
  closedReason: AgentFeedbackCloseReason | null
  closedNote: string | null
  closedBy: string | null
}
