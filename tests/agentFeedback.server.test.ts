import { afterAll, beforeAll, expect, it } from 'vitest'
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { AdminAgentFeedbackPage, AdminStats } from '../src/lib/api'
import { Client, startServer, type Server } from './harness.ts'

/* /mcp is stateless: initialize and every tool call are separate requests,
   each served by a fresh MCP server. The client's name has to survive that. */

let server: Server
let admin: Client
let member: Client
let agent: McpClient

beforeAll(async () => {
  server = await startServer({ ADMIN_EMAILS: 'feedback-admin@test.dev' })
  admin = await new Client(server).signUp('feedback-admin@test.dev', 'Feedback Admin')
  member = await new Client(server).signUp('feedback-member@test.dev', 'Feedback Member')
  const { secret } = await (await member.post('/api/agent-keys', { name: 'Feedback agent' })).json()
  agent = new McpClient({ name: 'http-feedback-client', version: '1.0.0' })
  await agent.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', server.base), {
      requestInit: { headers: { Authorization: `Bearer ${secret}` } },
    }),
  )
}, 60_000)

afterAll(async () => {
  await agent?.close()
  await server?.stop()
})

it('records the client named at initialize on a later tool call, and lists it for admins only', async () => {
  const result = await agent.callTool({
    name: 'share_feedback',
    arguments: { category: 'improvement', message: 'get_canvas could include frame thumbnails', agent_name: 'Tester' },
  })
  expect(result.isError).toBeFalsy()

  const page: AdminAgentFeedbackPage = await (await admin.get('/api/admin/agent-feedback')).json()
  expect(page.reports[0]).toMatchObject({
    kind: 'feedback',
    client: 'http-feedback-client',
    agentName: 'Tester',
    user: { email: 'feedback-member@test.dev' },
  })
  expect((await member.get('/api/admin/agent-feedback')).status).toBe(404)
})

it('lets instance admins alone close and reopen a report', async () => {
  const result = await agent.callTool({
    name: 'report_issue',
    arguments: { category: 'confusing', message: 'a report to close over the API' },
  })
  expect(result.isError).toBeFalsy()
  const list = async (state: string): Promise<AdminAgentFeedbackPage> =>
    (await admin.get(`/api/admin/agent-feedback?q=close+over+the+API&state=${state}`)).json()
  const openCount = async () => ((await (await admin.get('/api/admin/stats')).json()) as AdminStats).agentFeedback
  const [report] = (await list('open')).reports
  const path = `/api/admin/agent-feedback/${report!.id}`
  const openBefore = await openCount()

  expect((await member.post(`${path}/close`, { reason: 'fixed' })).status).toBe(404)
  expect((await member.post(`${path}/reopen`, { closedAt: 1 })).status).toBe(404)
  expect((await admin.post(`${path}/close`, { reason: 'bored' })).status).toBe(400)
  expect((await admin.post(`${path}/close`, { reason: 'fixed', note: 'x'.repeat(501) })).status).toBe(400)
  expect((await list('open')).reports).toHaveLength(1)

  expect((await admin.post(`${path}/close`, { reason: 'wont_do', note: 'by design' })).status).toBe(200)
  expect((await admin.post(`${path}/close`, { reason: 'fixed' })).status).toBe(409)
  expect((await list('open')).reports).toEqual([])
  expect((await list('closed')).reports[0]).toMatchObject({
    closedReason: 'wont_do',
    closedNote: 'by design',
    closedByUser: { email: 'feedback-admin@test.dev' },
  })
  expect(await openCount()).toBe(openBefore - 1)

  expect((await member.post(`${path}/reopen`, { closedAt: 1 })).status).toBe(404)
  const [closed] = (await list('closed')).reports
  expect((await admin.post(`${path}/reopen`, {})).status).toBe(400)
  expect((await admin.post(`${path}/reopen`, { closedAt: closed!.closedAt! - 1 })).status).toBe(409)
  expect((await list('closed')).reports).toHaveLength(1)
  expect((await admin.post(`${path}/reopen`, { closedAt: closed!.closedAt })).status).toBe(200)
  expect((await list('open')).reports[0]).toMatchObject({ closedAt: null, closedReason: null })
  expect(await openCount()).toBe(openBefore)
  expect((await admin.post('/api/admin/agent-feedback/nope/close', { reason: 'fixed' })).status).toBe(404)
})
