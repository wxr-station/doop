import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'
import type { AgentRole } from '../shared/agents.ts'
import type { BuiltInAgent, CustomAgent } from '../shared/customAgents.ts'

/**
 * External custom agents and a team's default agent against the REAL server
 * (see ./harness.ts): an external agent is on the team like any other, but
 * Doop never runs it; a mention of it goes out on the comment webhooks with
 * its handle, and it can be the agent work addressed to no one goes to,
 * which lets Doop be switched off.
 */

let server: Server
let owner: Client
let workspaceId: string
let receiver: HttpServer
const deliveries: Record<string, unknown>[] = []

const WORKER = {
  name: 'Builder',
  handle: 'builder',
  color: '#475569',
  blurb: 'Builds it in the app',
  brief: '',
  reviewer: false,
  external: true,
}

beforeAll(async () => {
  receiver = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk: Buffer) => (body += String(chunk)))
    req.on('end', () => {
      deliveries.push(JSON.parse(body) as Record<string, unknown>)
      res.writeHead(204).end()
    })
  })
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve))
  server = await startServer({ RESIDENT_TASK_LIMIT: '100', WEBHOOK_ALLOW_PRIVATE_URLS: 'true' })
  owner = await new Client(server).signUp('external-owner@test.dev', 'Owner')
  workspaceId = (await (await owner.post('/api/workspaces', { name: 'Outside Co' })).json()).id
  const port = (receiver.address() as AddressInfo).port
  const hook = await owner.post('/api/webhooks', {
    url: `http://127.0.0.1:${port}/doop`,
    events: ['comment.created', 'comment.replied'],
  })
  expect(hook.status).toBe(200)
}, 70_000)

afterAll(async () => {
  await server?.stop()
  await new Promise((resolve) => receiver?.close(resolve))
})

const scoped = (path: string) => `${path}${path.includes('?') ? '&' : '?'}workspace=${workspaceId}`

async function canvas(): Promise<{ id: string; pageId: string }> {
  const made = await (await owner.post('/api/canvases', { name: 'Handoff', workspaceId })).json()
  return { id: made.id, pageId: made.pages[0].id }
}

async function comment(where: { id: string; pageId: string }, text: string) {
  const res = await owner.post(`/api/canvases/${where.id}/comments`, { pageId: where.pageId, x: 0, y: 0, text })
  expect(res.status).toBe(200)
  return res.json()
}

async function deliveryFor(commentId: string): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    const found = deliveries.find((d) => (d.comment as { id: string } | undefined)?.id === commentId)
    if (found) return found
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`no delivery for comment ${commentId}`)
}

const team = async (canvasId: string): Promise<AgentRole[]> =>
  (await (await owner.get(`/api/canvases/${canvasId}`)).json()).team

describe('an external custom agent', () => {
  it('is created without instructions and sits on the team with its color', async () => {
    const res = await owner.post(scoped('/api/agents'), WORKER)
    expect(res.status).toBe(200)
    const agent: CustomAgent = await res.json()
    expect(agent).toMatchObject({ id: 'builder', name: 'Builder', color: '#475569', external: true, brief: '' })
    const here = await canvas()
    expect((await team(here.id)).find((a) => a.id === 'builder')).toMatchObject({ external: true, color: '#475569' })
  })

  it('stays external: mentions it took cost nothing, so the resident never starts running them', async () => {
    const res = await owner.patch(scoped('/api/agents/builder'), { external: false, blurb: 'Builds it' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ external: true, blurb: 'Builds it' })
  })

  it('is handed a mention on the comment webhook, with its handle, and Doop does not take it', async () => {
    const here = await canvas()
    const asked = await comment(here, '@builder make the hero sticky')
    expect(asked).toMatchObject({ forAgent: true, targetAgent: 'Builder' })
    const delivery = await deliveryFor(asked.id)
    expect(delivery).toMatchObject({
      type: 'comment.created',
      addressed: { handle: 'builder', name: 'Builder', external: true },
      comment: { id: asked.id, targetAgent: 'Builder' },
    })
    /* it costs no resident task: Doop runs nothing for it */
    const meter = await (await owner.get('/api/agent-allowance')).json()
    expect(meter.used).toBe(0)
  })

  it('leaves `addressed` null on a comment that mentions no agent, and names a built-in as not external', async () => {
    const here = await canvas()
    const plain = await comment(here, 'looks good to me')
    expect((await deliveryFor(plain.id)).addressed).toBeNull()
    const doop = await comment(here, '@doop tidy the footer')
    expect((await deliveryFor(doop.id)).addressed).toEqual({ handle: 'doop', name: 'Doop', external: false })
  })

  it('takes no cards: its work comes from comments', async () => {
    const here = await canvas()
    const res = await owner.post(`/api/canvases/${here.id}/cards`, { title: 'Build the hero', agents: ['builder'] })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ agent: 'builder' })
  })
})

describe('the team’s default agent', () => {
  const builtIn = async (id: string) =>
    ((await (await owner.get(scoped('/api/agents/builtin'))).json()) as BuiltInAgent[]).find((a) => a.id === id)!

  it('is Doop until the team picks another, and Doop stays on while it is the default', async () => {
    expect(await (await owner.get(scoped('/api/agents/default'))).json()).toEqual({ agent: 'doop' })
    expect((await owner.patch(scoped('/api/agents/builtin/doop'), { disabled: true })).status).toBe(400)
  })

  it('takes any agent on the team, an external one included, and refuses others', async () => {
    expect((await owner.put(scoped('/api/agents/default'), { agent: 'nobody' })).status).toBe(400)
    const res = await owner.put(scoped('/api/agents/default'), { agent: 'builder' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ agent: 'builder' })
    const here = await canvas()
    const roster = await team(here.id)
    expect(roster.filter((a) => a.isDefault).map((a) => a.id)).toEqual(['builder'])
  })

  it('lets Doop and the rest of the built-in team be switched off once another is the default', async () => {
    for (const id of ['doop', 'ux', 'copy', 'brand', 'a11y', 'polish'])
      expect((await owner.patch(scoped(`/api/agents/builtin/${id}`), { disabled: true })).status).toBe(200)
    expect(await builtIn('doop')).toMatchObject({ enabled: false })
    const here = await canvas()
    expect((await team(here.id)).map((a) => a.id)).toEqual(['builder'])
    /* a switched-off agent cannot be the default */
    expect((await owner.put(scoped('/api/agents/default'), { agent: 'doop' })).status).toBe(400)
  })

  it('keeps the default from being removed', async () => {
    const res = await owner.delete(scoped('/api/agents/builder'))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/default agent/)
  })

  it('hands work for a switched-off agent to the default', async () => {
    const here = await canvas()
    /* @doop is off on this team, so the mention is no one's: a note for people */
    const note = await comment(here, '@doop anything?')
    expect(note.forAgent).toBeUndefined()
    /* a card addressed to no one goes to the default, which takes none */
    const card = await owner.post(`/api/canvases/${here.id}/cards`, { title: 'Ship it' })
    expect(card.status).toBe(400)
    expect(await card.json()).toMatchObject({ agent: 'builder' })
  })

  it('goes back to Doop when Doop is picked again', async () => {
    expect((await owner.patch(scoped('/api/agents/builtin/doop'), { disabled: false })).status).toBe(200)
    expect((await owner.put(scoped('/api/agents/default'), { agent: 'doop' })).status).toBe(200)
    expect(await (await owner.get(scoped('/api/agents/default'))).json()).toEqual({ agent: 'doop' })
    expect((await owner.delete(scoped('/api/agents/builder'))).status).toBe(200)
  })
})
