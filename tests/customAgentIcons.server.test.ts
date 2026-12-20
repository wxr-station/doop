import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'
import type { AgentRole } from '../shared/agents.ts'
import { MAX_AGENT_ICON_BYTES, type CustomAgent } from '../shared/customAgents.ts'

/**
 * A custom agent's icon against the REAL server (see ./harness.ts): uploaded
 * as PNG or SVG bytes, checked by type and size, stored as an `/a/` asset and
 * carried on the agent and the canvas's team. An agent may only point at an
 * icon stored that way.
 */

let server: Server
let owner: Client

/* a 1×1 transparent PNG */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
)
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>')
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1])

const AGENT = {
  name: 'Icon Tester',
  handle: 'icontester',
  color: '#0e8fa0',
  blurb: 'Checks pictures',
  brief: 'You check that every picture on the page has a caption and alt text.',
  reviewer: false,
}

function uploadIcon(client: Client, bytes: Buffer) {
  return client.req('/api/agents/icon', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: new Uint8Array(bytes),
  })
}

async function storedIcon(bytes: Buffer): Promise<string> {
  const res = await uploadIcon(owner, bytes)
  expect(res.status).toBe(200)
  return (await res.json()).icon
}

beforeAll(async () => {
  server = await startServer()
  owner = await new Client(server).signUp('icons-owner@test.dev', 'Owner')
}, 70_000)

afterAll(() => server?.stop())

describe('the icon upload', () => {
  it('stores a PNG or an SVG as an /a/ asset, typed by its bytes', async () => {
    const png = await storedIcon(PNG)
    expect(png).toMatch(/^\/a\/[A-Za-z0-9_-]+\.png$/)
    const svg = await storedIcon(SVG)
    expect(svg).toMatch(/^\/a\/[A-Za-z0-9_-]+\.svg$/)
    const served = await owner.get(svg)
    expect(served.headers.get('content-type')).toBe('image/svg+xml')
    expect(served.headers.get('content-security-policy')).toContain("default-src 'none'")
  })

  it('refuses another type, an empty body and anything over the limit', async () => {
    const jpeg = await uploadIcon(owner, JPEG)
    expect(jpeg.status).toBe(400)
    expect((await jpeg.json()).error).toMatch(/png and svg/)
    expect((await uploadIcon(owner, Buffer.alloc(0))).status).toBe(400)
    const big = Buffer.concat([PNG, Buffer.alloc(MAX_AGENT_ICON_BYTES)])
    expect((await uploadIcon(owner, big)).status).toBe(400)
  })

  it('is refused to someone signed out', async () => {
    expect((await uploadIcon(new Client(server), PNG)).status).toBe(401)
  })
})

describe('an agent with an icon', () => {
  it('is created with it, and its canvases’ team carries it', async () => {
    const icon = await storedIcon(PNG)
    const res = await owner.post('/api/agents', { ...AGENT, icon })
    expect(res.status).toBe(200)
    expect(((await res.json()) as CustomAgent).icon).toBe(icon)
    const canvas = await (await owner.post('/api/canvases', { name: 'Icons' })).json()
    const team: AgentRole[] = (await (await owner.get(`/api/canvases/${canvas.id}`)).json()).team
    expect(team.find((a) => a.id === 'icontester')?.icon).toBe(icon)
    /* the built-in team keeps the Doop mark */
    expect(team.filter((a) => !a.custom).every((a) => a.icon === undefined)).toBe(true)
  })

  it('changes it, and takes it away with null', async () => {
    const svg = await storedIcon(SVG)
    const changed = await owner.patch('/api/agents/icontester', { icon: svg })
    expect(changed.status).toBe(200)
    expect(((await changed.json()) as CustomAgent).icon).toBe(svg)
    const removed = await owner.patch('/api/agents/icontester', { icon: null })
    expect(removed.status).toBe(200)
    expect('icon' in (await removed.json())).toBe(false)
    const [listed] = (await (await owner.get('/api/agents')).json()) as CustomAgent[]
    expect(listed?.icon).toBeUndefined()
  })

  it('refuses an icon the upload did not store', async () => {
    for (const icon of [
      'https://example.com/a.png',
      'data:image/svg+xml,<svg onload="alert(1)"/>',
      '/a/../secret.png',
      '/a/nosuchasset.png',
      42,
    ]) {
      const res = await owner.patch('/api/agents/icontester', { icon })
      expect(res.status, String(icon)).toBe(400)
    }
    const fresh = await owner.post('/api/agents', { ...AGENT, name: 'Other', handle: 'other', icon: '/a/nope.svg' })
    expect(fresh.status).toBe(400)
  })

  it('refuses an upload of another type under an icon’s name', async () => {
    /* a profile photo is an /a/ asset too, but not a PNG or SVG icon */
    const photo = await owner.req('/api/me/avatar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(JPEG),
    })
    expect(photo.status).toBe(200)
    const { image } = await photo.json()
    const renamed = image.replace(/\.jpg$/, '.png')
    expect((await owner.patch('/api/agents/icontester', { icon: renamed })).status).toBe(400)
  })

  it('is never set on a built-in agent', async () => {
    const icon = await storedIcon(PNG)
    const res = await owner.patch('/api/agents/builtin/copy', { icon })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/Doop mark/)
  })
})
