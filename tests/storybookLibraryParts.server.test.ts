import { afterAll, beforeAll, expect, it } from 'vitest'
import type { StorybookRunResult } from '../shared/storybookSource'
import { Client, sharedServer, type Server } from './harness.ts'

/*
 * Library parts on a real server and database: a component library imports its Storybook saying
 * how its components mark their roots (rendered_as), publishes, and an app's import of a screen
 * that uses them writes those parts as instances of the library's components, linked to it.
 */

let server: Server
let owner: Client
let key: string
let libraryId: string
let appId: string

const json = async <T>(res: Response) => (await res.json()) as T

const story = (html: string, rules: string[] = []) => ({
  html,
  rules,
  vars: {},
  fontFaces: [],
  text: {},
  width: 80,
  height: 30,
  warnings: [],
})

const BUTTON_RULES = [
  '.ui-button { padding: 6px 12px; border-radius: 6px; }',
  '.ui-button--primary { background: #111; color: #fff; }',
  '.ui-button--ghost { background: transparent; color: #111; }',
  '.ui-button[data-full] { width: 100%; }',
]

const button = {
  title: 'Actions/Button',
  name: 'Button',
  storyId: 'actions-button--default',
  props: [
    { name: 'variant', arg: 'variant', kind: 'enum', options: ['primary', 'ghost'], default: 'primary' },
    { name: 'full', arg: 'full', kind: 'boolean', options: ['false', 'true'], default: 'false' },
  ],
  texts: [],
  base: story('<button class="ui-button ui-button--primary" data-variant="primary">Go</button>', BUTTON_RULES),
  variants: [
    {
      prop: 'variant',
      value: 'ghost',
      capture: story('<button class="ui-button ui-button--ghost" data-variant="ghost">Go</button>', BUTTON_RULES),
    },
    {
      prop: 'full',
      value: 'true',
      capture: story(
        '<button class="ui-button ui-button--primary" data-variant="primary" data-full="">Go</button>',
        BUTTON_RULES,
      ),
    },
  ],
  warnings: [],
}

const screen = {
  title: 'Screens/Today',
  name: 'Today',
  storyId: 'screens-today--default',
  props: [],
  texts: [],
  base: story(
    [
      '<main class="today">',
      '<h1>Today</h1>',
      '<svg class="chart" width="40" height="20"><path d="M0 20L40 0"></path></svg>',
      '<button class="ui-button ui-button--ghost w-full h-12" data-variant="ghost" data-full="">',
      'Log a drink<span class="ui-button-mark"></span>',
      '</button>',
      '</main>',
    ].join(''),
    [
      '.today { display: grid; gap: 8px; }',
      ...BUTTON_RULES,
      '.w-full { width: 100%; }',
      '.h-12 { height: 48px; }',
      '.ui-button-mark { border-top: 1px dashed; }',
    ],
  ),
  variants: [],
  warnings: [],
}

async function rpc(name: string, args: Record<string, unknown>) {
  const res = await fetch(`${server.base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: { agent_name: 'doop-storybook', ...args } },
    }),
  })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } }
  expect(body.result.isError, body.result.content[0]!.text).toBeFalsy()
  return body.result.content[0]!.text
}

interface Def {
  id: string
  name: string
  template: string
  mainFrameId: string | null
  css: string
  code?: { rendered?: unknown }
  source?: { canvasId: string; componentId: string; library?: boolean }
}

beforeAll(async () => {
  server = await sharedServer()
  owner = await new Client(server).signUp('library-parts@test.dev', 'Parts Owner')
  key = (await json<{ secret: string }>(await owner.post('/api/agent-keys', { name: 'CI' }))).secret
  const workspaceId = (await json<{ id: string }>(await owner.post('/api/workspaces', { name: 'Studio' }))).id
  libraryId = (await json<{ id: string }>(await owner.post('/api/canvases', { name: 'Kit', workspaceId }))).id
  appId = (await json<{ id: string }>(await owner.post('/api/canvases', { name: 'App', workspaceId }))).id
}, 60_000)

afterAll(() => server?.stop())

it('records how a library component marks its root, from its import’s convention', async () => {
  const job = JSON.parse(
    await rpc('import_storybook', {
      canvas_id: libraryId,
      url: 'http://localhost:6006/',
      captures: [button],
      rendered_as: { class_prefix: 'ui-' },
    }),
  ) as { state: string; result: StorybookRunResult }
  expect(job.state).toBe('done')
  expect(job.result.components[0]?.outcome).toBe('created')
  const { components } = await json<{ components: Def[] }>(await owner.get(`/api/canvases/${libraryId}`))
  expect(components.find((def) => def.name === 'Button')?.code?.rendered).toEqual({
    classes: ['ui-button'],
    prefix: 'ui-',
    props: { 'data-variant': 'variant', 'data-full': 'full' },
  })
  /* a run not told the convention (the import section's Sync now) reads the one kept on the source */
  const again = JSON.parse(
    await rpc('import_storybook', { canvas_id: libraryId, url: 'http://localhost:6006/', captures: [button] }),
  ) as { result: StorybookRunResult }
  expect(again.result.components[0]?.outcome).toBe('unchanged')

  const published = await owner.post(`/api/canvases/${libraryId}/library/publish`, {})
  expect(published.status, await published.clone().text()).toBe(200)
})

it('writes the library parts of an app’s screen as instances linked to the library', async () => {
  const job = JSON.parse(
    await rpc('import_storybook', { canvas_id: appId, url: 'http://localhost:6007/', captures: [screen] }),
  ) as { state: string; result: StorybookRunResult }
  expect(job.state).toBe('done')
  const today = job.result.components[0]!
  expect(today.outcome).toBe('created')
  expect(today.library).toMatchObject({
    instances: [{ name: 'Button', libraryId, library: 'Kit', count: 1 }],
    flat: [],
  })

  const { components, frames } = await json<{ components: Def[]; frames: { id: string; html?: string }[] }>(
    await owner.get(`/api/canvases/${appId}`),
  )
  const linked = components.find((def) => def.name === 'Button')!
  expect(linked.source).toMatchObject({ canvasId: libraryId, library: true })
  const made = components.find((def) => def.name === 'Today')!
  expect(made.template).toContain(`<doop-use component="${linked.id}"`)
  expect(made.template).toContain('full="true"')
  expect(made.template).toContain('variant="ghost"')

  /* its main draws the captured button: the app's classes and attributes, the instance marked */
  const main = frames.find((frame) => frame.id === made.mainFrameId)
  const drawn = (main?.html ?? '').match(/<button[^>]*data-doop-instance="[^"]+"[^>]*>.*?<\/button>/)?.[0] ?? ''
  expect(drawn).toContain('class="ui-button ui-button--ghost w-full h-12"')
  expect(drawn).toContain('data-full=""')
  expect(drawn).toContain('>Log a drink<span class="ui-button-mark"></span><')
  /* the screen's rules for what it drew inside the instance (an app's utility class, the part's
     own sub-element) stay with the screen: the instance draws the capture, not its component */
  expect(made.css).toContain('.h-12')
  expect(made.css).toContain('.w-full')
  expect(made.css).toContain('.ui-button-mark')
  expect(drawn).not.toContain('sb-root')

  /* the same screen again: nothing to send */
  const again = JSON.parse(
    await rpc('import_storybook', { canvas_id: appId, url: 'http://localhost:6007/', captures: [screen] }),
  ) as { result: StorybookRunResult }
  expect(again.result.components[0]?.outcome).toBe('unchanged')
})
