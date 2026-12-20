/**
 * Custom agents: specialists a person or a workspace adds to the built-in team
 * (shared/agents.ts). One is an ordinary `AgentRole` with `custom: true`; the
 * resident agent runs it the way it runs the Copywriter, with the agent's
 * instructions as its specialty. A canvas has its workspace's custom agents,
 * or on a personal canvas its owner's, the way it has a font library.
 *
 * An external agent (`external`) is handled outside Doop: the resident never
 * runs it, and a mention of it goes out on the canvas's comment webhooks
 * (shared/webhooks.ts `AddressedAgent`) for the service behind them to answer
 * under its name. Its instructions may be left empty.
 *
 * The handle (its role id, what people @mention) and the name (the identity it
 * works under in presence, tasks and comment threads) are fixed once it
 * exists: open work points at them, and so is whether it is external. Everything
 * else can change.
 */
import { AGENT_ROLES, isJobWorker, mentionsFor, type AgentRole } from './agents.ts'

export const MAX_CUSTOM_AGENTS = 20
export const MAX_AGENT_NAME = 32
export const MAX_AGENT_BLURB = 80
const MIN_AGENT_BRIEF = 20
export const MAX_AGENT_BRIEF = 2000

/** An agent's picture is a small badge: PNG or SVG, at most this many bytes. */
export const MAX_AGENT_ICON_BYTES = 64 * 1024
/** The file types the icon picker offers and the upload accepts. */
export const AGENT_ICON_ACCEPT = 'image/png,image/svg+xml'

/** An icon the server stored (`POST /api/agents/icon`): an `/a/` asset, PNG or
 *  SVG. Anything else is refused, so no agent can make its viewers fetch an
 *  address it chose. */
const AGENT_ICON = /^\/a\/[A-Za-z0-9_-]+\.(?:png|svg)$/

/** The URL an agent's mark may load, or undefined for the Doop mark. */
export function agentIconUrl(icon: unknown): string | undefined {
  return typeof icon === 'string' && AGENT_ICON.test(icon) ? icon : undefined
}

/** a lowercase word: a letter, then letters and digits */
const HANDLE = /^[a-z][a-z0-9]{1,23}$/
const COLOR = /^#[0-9a-f]{6}$/i
// oxlint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/

/** The swatches the editor offers; any #rrggbb is accepted. */
export const CUSTOM_AGENT_COLORS = [
  '#E8432E',
  '#2743EE',
  '#8B5CF6',
  '#D98E04',
  '#0E8FA0',
  '#0E9F6E',
  '#DB2777',
  '#475569',
] as const

/** Where a custom agent lives: one workspace, or one person's own canvases. */
export type AgentScope = { workspaceId: string } | { personal: true }

export interface CustomAgent extends AgentRole {
  custom: true
  createdAt: number
}

/** What the editor sends to create an agent. */
export interface CustomAgentInput {
  handle: string
  name: string
  color: string
  blurb: string
  brief: string
  reviewer: boolean
  /** handled outside Doop: mentions go out on the canvas's webhooks instead
   *  of to the resident, and the instructions are optional. Fixed once the
   *  agent exists. */
  external: boolean
  /** its picture (`agentIconUrl`); left out, the Doop mark */
  icon?: string
}

/** What it sends to change one; the handle and the name stay. An icon of
 *  null takes the picture away. */
export type CustomAgentPatch = Partial<Pick<CustomAgentInput, 'color' | 'blurb' | 'brief' | 'reviewer'>> & {
  icon?: string | null
}

/** What it sends to change a built-in agent for one team: the same fields
 *  but the icon (the built-in team wears the Doop mark), and whether the
 *  agent is switched off. */
export type BuiltInAgentPatch = Omit<CustomAgentPatch, 'icon'> & { disabled?: boolean }

/** A built-in agent as one team has it: its values with the team's changes
 *  applied, whether it is on, and whether anything differs from how it ships. */
export interface BuiltInAgent extends AgentRole {
  enabled: boolean
  edited: boolean
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

/** Whether a string is shaped like a custom agent's handle. Code that cannot
 *  see a canvas's agents (an automation step's parser) keeps such an id; the
 *  canvas's roster decides what it names when the work runs. */
export function isAgentHandle(id: string): boolean {
  return HANDLE.test(id)
}

/** A handle no built-in agent answers to already. */
function handleTaken(handle: string): boolean {
  return AGENT_ROLES.some((role) => mentionsFor(role).includes(handle))
}

/** A name a built-in agent or a server job already works under. */
function nameTaken(name: string): boolean {
  const key = name.toLowerCase()
  return isJobWorker(name) || AGENT_ROLES.some((role) => role.name.toLowerCase() === key)
}

/** A suggested handle for a name: its letters and digits, lowercased. */
export function handleFor(name: string): string {
  const squashed = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/^[0-9]+/, '')
  return squashed.slice(0, 24)
}

function text(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : ''
}

function blurbOf(raw: unknown): Parsed<string> {
  const blurb = text(raw)
  if (!blurb) return { ok: false, error: 'add a one-line description' }
  if (blurb.length > MAX_AGENT_BLURB)
    return { ok: false, error: `keep the description under ${MAX_AGENT_BLURB} characters` }
  return { ok: true, value: blurb }
}

/** `optional`: an external agent's instructions, which no resident reads,
 *  may be left empty. */
function briefOf(raw: unknown, optional = false): Parsed<string> {
  /* line breaks are kept: instructions read better as a list */
  const brief = typeof raw === 'string' ? raw.trim() : ''
  if (optional && !brief) return { ok: true, value: '' }
  if (brief.length < MIN_AGENT_BRIEF) return { ok: false, error: 'describe what the agent does in a sentence or two' }
  if (brief.length > MAX_AGENT_BRIEF)
    return { ok: false, error: `keep the instructions under ${MAX_AGENT_BRIEF} characters` }
  return { ok: true, value: brief }
}

/** Why an icon is refused: not shaped like a stored icon, or (the server's
 *  check) not one this team uploaded. */
export const ICON_ERROR = 'upload the icon again: it must be a PNG or SVG stored here'

/** `nullable`: a patch's null takes the icon away. */
function iconOf(raw: unknown, nullable: boolean): Parsed<string | null> {
  if (raw === null && nullable) return { ok: true, value: null }
  const icon = agentIconUrl(raw)
  return icon ? { ok: true, value: icon } : { ok: false, error: ICON_ERROR }
}

function colorOf(raw: unknown): Parsed<string> {
  return typeof raw === 'string' && COLOR.test(raw)
    ? { ok: true, value: raw.toUpperCase() }
    : { ok: false, error: 'pick a color' }
}

/** Check a new agent against the built-in team; the caller checks it against
 *  the custom agents already in its scope. */
export function parseCustomAgentInput(raw: unknown): Parsed<CustomAgentInput> {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const name = text(input.name)
  if (name.length < 2 || name.length > MAX_AGENT_NAME || CONTROL.test(name) || name.includes('@'))
    return { ok: false, error: `name the agent in 2 to ${MAX_AGENT_NAME} characters, without @` }
  if (nameTaken(name)) return { ok: false, error: `${name} is already on the team` }
  const handle = typeof input.handle === 'string' ? input.handle.trim().replace(/^@+/, '').toLowerCase() : ''
  if (!HANDLE.test(handle))
    return { ok: false, error: 'the handle is 2 to 24 lowercase letters and digits, starting with a letter' }
  if (handleTaken(handle)) return { ok: false, error: `@${handle} already belongs to a built-in agent` }
  const blurb = blurbOf(input.blurb)
  if (!blurb.ok) return blurb
  const external = input.external === true
  const brief = briefOf(input.brief, external)
  if (!brief.ok) return brief
  const color = colorOf(input.color)
  if (!color.ok) return color
  /* null or left out: no icon */
  const icon = input.icon === undefined || input.icon === null ? undefined : iconOf(input.icon, false)
  if (icon && !icon.ok) return icon
  return {
    ok: true,
    value: {
      handle,
      name,
      color: color.value,
      blurb: blurb.value,
      brief: brief.value,
      reviewer: input.reviewer === true,
      external,
      ...(icon?.value ? { icon: icon.value } : {}),
    },
  }
}

/** A built-in agent's patch. Whether it may be switched off depends on the
 *  team's default agent, which the server checks (an agent that is the
 *  default stays on: work addressed to no one goes to it). */
export function parseBuiltInAgentPatch(roleId: string, raw: unknown): Parsed<BuiltInAgentPatch> {
  if (!AGENT_ROLES.some((role) => role.id === roleId)) return { ok: false, error: 'no such built-in agent' }
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if ('external' in input) return { ok: false, error: 'a built-in agent always runs in Doop' }
  if ('icon' in input) return { ok: false, error: 'a built-in agent wears the Doop mark' }
  const fields = parseCustomAgentPatch(raw)
  if (!fields.ok) return fields
  const { icon: _icon, ...patch } = fields.value
  /* a built-in agent always runs in Doop, so it keeps instructions */
  const problem = patch.brief === undefined ? null : briefProblem({ brief: patch.brief })
  if (problem) return { ok: false, error: problem }
  if (!('disabled' in input)) return { ok: true, value: patch }
  return { ok: true, value: { ...patch, disabled: input.disabled === true } }
}

/** A custom agent's patch. Whether it is external is fixed once it exists, like
 *  its handle: mentions it took while external cost no resident task, so it
 *  never starts running them. Its instructions may be emptied only while it
 *  is external; the server checks the agent as the patch leaves it
 *  (`briefProblem`). */
export function parseCustomAgentPatch(raw: unknown): Parsed<CustomAgentPatch> {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const patch: CustomAgentPatch = {}
  if ('blurb' in input) {
    const blurb = blurbOf(input.blurb)
    if (!blurb.ok) return blurb
    patch.blurb = blurb.value
  }
  if ('brief' in input) {
    const brief = briefOf(input.brief, true)
    if (!brief.ok) return brief
    patch.brief = brief.value
  }
  if ('color' in input) {
    const color = colorOf(input.color)
    if (!color.ok) return color
    patch.color = color.value
  }
  if ('reviewer' in input) patch.reviewer = input.reviewer === true
  if ('icon' in input) {
    const icon = iconOf(input.icon, true)
    if (!icon.ok) return icon
    patch.icon = icon.value
  }
  return { ok: true, value: patch }
}

/** Why an agent's instructions will not do as they stand, or null: one the
 *  resident runs needs them, an external one may go without. */
export function briefProblem(agent: { brief: string; external?: boolean }): string | null {
  const brief = briefOf(agent.brief, !!agent.external)
  return brief.ok ? null : brief.error
}

/** The agent a team picks as its default, by id (a built-in's id or a custom
 *  agent's handle); the server checks it is on the team and switched on. */
export function parseDefaultAgent(raw: unknown): Parsed<string> {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const id = typeof input.agent === 'string' ? input.agent.trim().replace(/^@+/, '').toLowerCase() : ''
  return HANDLE.test(id) ? { ok: true, value: id } : { ok: false, error: 'pick an agent' }
}
