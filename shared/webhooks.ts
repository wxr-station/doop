import type { AgentRole } from './agents.ts'

/** Canvas events an outbound webhook can subscribe to. Names are stable API:
 *  they appear in the X-Doop-Event header and the payload's `type`. */
export const WEBHOOK_EVENTS = [
  'comment.created',
  'comment.replied',
  'comment.resolved',
  'frame.created',
  'task.completed',
  'task.failed',
] as const

export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number]

/** A webhook as the settings page sees it: never the secret. */
export interface WebhookInfo {
  id: string
  url: string
  events: WebhookEventType[]
  enabled: boolean
  createdAt: number
  /** HTTP status of the last delivery attempt; null = no response (network, timeout, refused) */
  lastStatus: number | null
  lastAt: number | null
  lastError: string | null
  /** consecutive failed deliveries; resets on the first success */
  failures: number
  /** the one canvas it hears from; null = every canvas the owner can reach */
  canvasId: string | null
  /** the agent_name of the MCP agent that made it; null when its owner did */
  createdByAgent: string | null
  /** the canvas's name, for Settings to show; null for an account-wide hook
   *  or a canvas that is gone */
  canvasName?: string | null
}

/** Hooks an MCP agent may keep on one canvas (within the account's cap). */
export const MAX_AGENT_WEBHOOKS_PER_CANVAS = 3

export interface WebhookDeliveryResult {
  ok: boolean
  status: number | null
  error?: string
}

/**
 * The agent a comment @mentioned, as `comment.created` and `comment.replied`
 * deliveries carry it (`addressed`, null when the text mentions no agent).
 * `external` says Doop's resident will not act on it: the receiver is the
 * one asked to, and answers in the thread under `name` (MCP
 * `reply_to_comment`, the comments API), resolving the thread when done.
 *
 * Kept an object, not a bare handle, so a later delivery can say more about
 * the request without a new field per detail: the reply a person picks from
 * an agent's structured answer (options to choose from, approve or reject)
 * would come back on the same events, addressed the same way.
 */
export interface AddressedAgent {
  /** what people @mention: a built-in agent's id or a custom agent's handle */
  handle: string
  /** the name it works under in presence, tasks and threads */
  name: string
  external: boolean
}

export function addressedAgent(role: Pick<AgentRole, 'id' | 'name' | 'external'>): AddressedAgent {
  return { handle: role.id, name: role.name, external: !!role.external }
}
