import { reportError } from './errorReports.ts'
import express, { Router, type Request, type Response } from 'express'
import {
  ICON_ERROR,
  MAX_AGENT_ICON_BYTES,
  parseBuiltInAgentPatch,
  parseCustomAgentInput,
  parseCustomAgentPatch,
  parseDefaultAgent,
  type AgentScope,
} from '../shared/customAgents.ts'
import {
  AgentInputError,
  createCustomAgent,
  deleteCustomAgent,
  getDefaultAgent,
  listBuiltInAgents,
  listCustomAgents,
  resetBuiltInAgent,
  setDefaultAgent,
  updateBuiltInAgent,
  updateCustomAgent,
} from './customAgents.ts'
import { isWorkspaceMember } from './workspaces.ts'
import { broadcastCustomAgents } from './actions.ts'
import { captureFeature } from './featureEvents.ts'
import { AgentIconError, isAgentIcon, storeAgentIcon } from './agentIcons.ts'
import { rateLimiter } from './rateLimit.ts'

/* every upload is a stored asset, kept whether or not an agent ends up
   wearing it, so each person gets a handful an hour */
const iconUploads = rateLimiter({ limit: 30, windowMs: 60 * 60_000 })

/** /api/agents: the custom agents Settings and Workspace manage, and under
 *  /api/agents/builtin the same team's changes to the built-in agents. `?workspace=`
 *  names a workspace's (members only); without it they are the signed-in
 *  person's own, used on their personal canvases. The /api session gate
 *  upstream means impersonating admins can look but not change anything. */
export const customAgentsRouter = Router()

/** Whether a person may read and change a scope's agents. */
function canUseAgentScope(scope: AgentScope, userId: string): boolean {
  return 'personal' in scope || isWorkspaceMember(scope.workspaceId, userId)
}

function scopeOf(req: Request, res: Response): AgentScope | null {
  const workspace = req.query.workspace
  const scope: AgentScope = typeof workspace === 'string' && workspace ? { workspaceId: workspace } : { personal: true }
  if (canUseAgentScope(scope, req.user!.id)) return scope
  res.status(403).json({ error: 'you are not a member of this workspace' })
  return null
}

function announce(scope: AgentScope, userId: string) {
  broadcastCustomAgents('workspaceId' in scope ? scope : { ownerId: userId })
}

function failed(res: Response, e: unknown, what: string) {
  if (e instanceof AgentInputError) res.status(400).json({ error: e.message })
  else {
    reportError(e, { where: `agents.${what}`, req: res.req })
    res.status(500).json({ error: `the agent could not be ${what === 'delete' ? 'removed' : 'saved'} — try again` })
  }
}

/** An icon the body names must be one stored by the route below, by someone
 *  on the scope's team: the person themself, or a member of the workspace.
 *  `current` (the agent's icon already) passes as it is, so an agent whose
 *  icon came from someone who has since left can still be edited. */
async function iconRefused(
  icon: string | null | undefined,
  scope: AgentScope,
  req: Request,
  res: Response,
  current?: string,
): Promise<boolean> {
  if (!icon || icon === current) return false
  const userId = req.user!.id
  const uploadedByTeam = (ownerId: string) =>
    'workspaceId' in scope ? isWorkspaceMember(scope.workspaceId, ownerId) : ownerId === userId
  if (await isAgentIcon(icon, uploadedByTeam)) return false
  res.status(400).json({ error: ICON_ERROR })
  return true
}

/* An agent's icon: raw PNG or SVG bytes in, its URL out, which the agent form
   then sends as the agent's `icon`. The type comes from the bytes. */
customAgentsRouter.post(
  '/icon',
  express.raw({ type: () => true, limit: MAX_AGENT_ICON_BYTES + 1024 }),
  async (req, res) => {
    const userId = req.user!.id
    if (!iconUploads.take(userId)) {
      res.set('Retry-After', String(Math.ceil(iconUploads.retryAfter(userId) / 1000)))
      return res.status(429).json({ error: 'too many icon uploads — try again later' })
    }
    try {
      const icon = await storeAgentIcon(req.user!.id, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0))
      res.json({ icon })
    } catch (e) {
      if (e instanceof AgentIconError) res.status(400).json({ error: e.message })
      else {
        reportError(e, { where: 'agents.icon', req })
        res.status(500).json({ error: 'the icon could not be saved — try again' })
      }
    }
  },
)

customAgentsRouter.get('/', (req, res) => {
  const scope = scopeOf(req, res)
  if (scope) res.json(listCustomAgents(scope, req.user!.id))
})

customAgentsRouter.post('/', async (req, res) => {
  const scope = scopeOf(req, res)
  if (!scope) return
  const input = parseCustomAgentInput(req.body)
  if (!input.ok) return res.status(400).json({ error: input.error })
  if (await iconRefused(input.value.icon, scope, req, res)) return
  const userId = req.user!.id
  try {
    const agent = await createCustomAgent(scope, userId, input.value, () => canUseAgentScope(scope, userId))
    announce(scope, userId)
    captureFeature(userId, 'custom_agent_created', 'ui', {
      scope: 'workspaceId' in scope ? 'workspace' : 'personal',
      reviewer: input.value.reviewer,
      external: input.value.external,
    })
    res.json(agent)
  } catch (e) {
    failed(res, e, 'create')
  }
})

customAgentsRouter.patch('/:handle', async (req, res) => {
  const scope = scopeOf(req, res)
  if (!scope) return
  const patch = parseCustomAgentPatch(req.body)
  if (!patch.ok) return res.status(400).json({ error: patch.error })
  const userId = req.user!.id
  const current = listCustomAgents(scope, userId).find((agent) => agent.id === req.params.handle)?.icon
  if (await iconRefused(patch.value.icon, scope, req, res, current)) return
  try {
    const agent = await updateCustomAgent(scope, userId, req.params.handle, patch.value, () =>
      canUseAgentScope(scope, userId),
    )
    if (!agent) return res.status(404).json({ error: 'agent not found' })
    announce(scope, userId)
    res.json(agent)
  } catch (e) {
    failed(res, e, 'update')
  }
})

customAgentsRouter.delete('/:handle', async (req, res) => {
  const scope = scopeOf(req, res)
  if (!scope) return
  const userId = req.user!.id
  try {
    if (!(await deleteCustomAgent(scope, userId, req.params.handle, () => canUseAgentScope(scope, userId))))
      return res.status(404).json({ error: 'agent not found' })
    announce(scope, userId)
    res.json({ ok: true })
  } catch (e) {
    failed(res, e, 'delete')
  }
})

/* the built-in agents as this team has them: on or off, and edited */
customAgentsRouter.get('/builtin', (req, res) => {
  const scope = scopeOf(req, res)
  if (scope) res.json(listBuiltInAgents(scope, req.user!.id))
})

customAgentsRouter.patch('/builtin/:id', async (req, res) => {
  const scope = scopeOf(req, res)
  if (!scope) return
  const patch = parseBuiltInAgentPatch(req.params.id, req.body)
  if (!patch.ok) return res.status(400).json({ error: patch.error })
  const userId = req.user!.id
  try {
    const agent = await updateBuiltInAgent(scope, userId, req.params.id, patch.value, () =>
      canUseAgentScope(scope, userId),
    )
    if (!agent) return res.status(404).json({ error: 'agent not found' })
    announce(scope, userId)
    if (patch.value.disabled !== undefined)
      captureFeature(userId, 'builtin_agent_toggled', 'ui', { role: req.params.id, enabled: !patch.value.disabled })
    res.json(agent)
  } catch (e) {
    failed(res, e, 'update')
  }
})

/* undo the team's edits to a built-in agent; on or off stays */
customAgentsRouter.delete('/builtin/:id', async (req, res) => {
  const scope = scopeOf(req, res)
  if (!scope) return
  const userId = req.user!.id
  try {
    const agent = await resetBuiltInAgent(scope, userId, req.params.id, () => canUseAgentScope(scope, userId))
    if (!agent) return res.status(404).json({ error: 'agent not found' })
    announce(scope, userId)
    res.json(agent)
  } catch (e) {
    failed(res, e, 'update')
  }
})

/* the agent work addressed to no one goes to: { agent: <built-in id or handle> } */
customAgentsRouter.get('/default', (req, res) => {
  const scope = scopeOf(req, res)
  if (scope) res.json({ agent: getDefaultAgent(scope, req.user!.id) })
})

customAgentsRouter.put('/default', async (req, res) => {
  const scope = scopeOf(req, res)
  if (!scope) return
  const picked = parseDefaultAgent(req.body)
  if (!picked.ok) return res.status(400).json({ error: picked.error })
  const userId = req.user!.id
  try {
    const agent = await setDefaultAgent(scope, userId, picked.value, () => canUseAgentScope(scope, userId))
    announce(scope, userId)
    captureFeature(userId, 'default_agent_set', 'ui', { builtIn: agent === 'doop' })
    res.json({ agent })
  } catch (e) {
    failed(res, e, 'update')
  }
})
