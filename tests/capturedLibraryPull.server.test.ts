import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseFragment, serializeOuter, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { findMarked } from '../shared/componentEngine.ts'
import { DOOP_ATTR } from '../shared/doopAttrs.ts'
import { Client, sharedServer, type Server } from './harness.ts'

/*
 * A library is imported again and published, and a canvas holding an app's screens pulls it: the
 * parts of those screens drawn as captured keep what the app drew, root and content, however the
 * library component's own markup moved, and a frame placing a screen gains no override.
 */

let server: Server
let owner: Client
let key: string
let accounts = 0

const json = async <T>(res: Response) => (await res.json()) as T

const story = (html: string) => ({
  html,
  rules: [
    '.ui-panel { padding: 8px; }',
    '.ui-chip { padding: 2px 6px; }',
    '.ui-chip--loud { color: red; }',
    '.planner { display: grid; }',
  ],
  vars: {},
  fontFaces: [],
  text: {},
  width: 80,
  height: 30,
  warnings: [],
})

const capture = (name: string, base: string, more: object = {}) => ({
  title: `Parts/${name}`,
  name,
  storyId: `parts-${name.toLowerCase()}--default`,
  props: [],
  texts: [],
  base: story(base),
  variants: [],
  warnings: [],
  ...more,
})

const chip = (open: string, close: string, inner = 'Sample chip') =>
  capture('Chip', `<${open} class="ui-chip" data-tone="quiet">${inner}</${close}>`, {
    props: [{ name: 'tone', arg: 'tone', kind: 'enum', options: ['quiet', 'loud'], default: 'quiet' }],
    variants: [
      {
        prop: 'tone',
        value: 'loud',
        capture: story(`<${open} class="ui-chip ui-chip--loud" data-tone="loud">${inner}</${close}>`),
      },
    ],
  })
const panel = (open: string, close: string, inner = '<h3>Sample panel</h3>') =>
  capture('Panel', `<${open} class="ui-panel">${inner}</${close}>`)

const planner = (extra = '') =>
  capture(
    'Planner',
    [
      '<main class="planner">',
      '<section class="ui-panel wide" role="group"><h3>Tuesday</h3><p>Two errands</p>',
      '<button type="button" class="ui-chip ui-chip--loud" data-tone="loud"><b>Post office</b></button>',
      '</section>',
      '<button type="button" class="ui-chip" data-tone="quiet" title="Add">Add errand</button>',
      extra,
      '</main>',
    ].join(''),
  )

const FIRST = [chip('button type="button"', 'button'), panel('section role="group"', 'section')]

/** The library's next version, by what moved in it. */
const NEXT = {
  'root tag changed': [
    chip('a href="/sample"', 'a', '<i>New sample chip</i>'),
    panel('article data-surface="raised"', 'article', '<header>New sample panel</header>'),
  ],
  'root tag unchanged': [
    chip('button aria-live="polite"', 'button', '<i>New sample chip</i>'),
    panel('section data-surface="raised"', 'section', '<header>New sample panel</header>'),
  ],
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
      params: { name, arguments: { agent_name: 'Tester', ...args } },
    }),
  })
  const body = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } }
  expect(body.result.isError, body.result.content[0]!.text).toBeFalsy()
  return body.result.content[0]!.text
}

interface CanvasBody {
  components: { id: string; name: string; template: string; rev: number; renderRev?: number }[]
  frames: { id: string; name: string; html: string }[]
}

const canvasOf = async (id: string) => json<CanvasBody>(await owner.get(`/api/canvases/${id}`))

/** The screens a document draws, as the page sees them: without Doop's own attributes. */
function screens(html: string): string[] {
  const strip = (el: Tree.Element) => {
    el.attrs = el.attrs.filter((attr) => !attr.name.startsWith('data-doop-'))
    el.attrs.sort((a, b) => a.name.localeCompare(b.name))
    for (const child of el.childNodes) if ('tagName' in child) strip(child)
  }
  return [...html.matchAll(/<main\b[^]*?<\/main>/g)].map(([main]) => {
    const el = parseFragment(main).childNodes[0] as Tree.Element
    strip(el)
    return serializeOuter(el)
  })
}

/** The overrides the placed screens carry: none, when nobody edited them. */
const overridesOf = (html: string) =>
  findMarked(html, DOOP_ATTR.instance).map(
    ({ el }) => el.attrs.find((attr) => attr.name === DOOP_ATTR.overrides)?.value ?? '',
  )

beforeAll(async () => {
  server = await sharedServer()
}, 60_000)

afterAll(() => server?.stop())

const importStories = (canvasId: string, port: number, captures: object[], more: object = {}) =>
  rpc('import_storybook', { canvas_id: canvasId, url: `http://localhost:${port}/`, captures, ...more })

const TOOLS = ['sync_component', 'update_library_everywhere'] as const

describe.each(Object.entries(NEXT))('a library update, %s', (_, next) => {
  it.each(TOOLS)('pulled with %s leaves what an app’s screen drew', async (tool) => {
    /* an account of its own: imports are rate limited by account */
    owner = await new Client(server).signUp(`captured-pull-${++accounts}@test.dev`, 'Pull Owner')
    key = (await json<{ secret: string }>(await owner.post('/api/agent-keys', { name: 'CI' }))).secret
    const workspaceId = (await json<{ id: string }>(await owner.post('/api/workspaces', { name: 'Studio' }))).id
    const create = async (name: string) =>
      (await json<{ id: string }>(await owner.post('/api/canvases', { name, workspaceId }))).id
    const library = await create('Kit')
    const app = await create('App')

    await importStories(library, 6006, FIRST, { rendered_as: { class_prefix: 'ui-' } })
    expect((await owner.post(`/api/canvases/${library}/library/publish`, {})).status).toBe(200)
    await importStories(app, 6007, [planner()])
    await rpc('create_frame', {
      canvas_id: app,
      name: 'Flow',
      html: '<!doctype html><html><head></head><body><h1>Flow</h1><doop-use component="Planner"></doop-use></body></html>',
    })

    const before = await canvasOf(app)
    const drawn = screens(before.frames.find((frame) => frame.name === 'Flow')!.html)[0]!
    expect(drawn).toContain('Post office')
    expect(drawn).toContain('title="Add"')
    const settled = async () => {
      const now = await canvasOf(app)
      const revs = new Map(now.components.map((def) => [def.id, def.renderRev ?? def.rev]))
      const behind = now.frames.some(({ html }) =>
        [...html.matchAll(/data-doop-instance="([^"]+)" data-doop-rev="(\d+)"/g)].some(
          ([, id, rev]) => revs.get(id!) !== Number(rev),
        ),
      )
      return behind ? undefined : now
    }
    const unchanged = async () => {
      await expect.poll(settled).toBeDefined()
      const now = await canvasOf(app)
      expect(now.frames.map((frame) => frame.name).sort()).toEqual(['Flow', 'Planner'])
      for (const frame of now.frames) expect(screens(frame.html), frame.name).toEqual([drawn])
      const flow = now.frames.find((frame) => frame.name === 'Flow')!
      expect(overridesOf(flow.html)).toEqual([''])
      return flow
    }

    /* twice: what the first pull left is what the second starts from */
    for (const [round, captures] of [next, FIRST].entries()) {
      await importStories(library, 6006, captures, { rendered_as: { class_prefix: 'ui-' } })
      expect((await owner.post(`/api/canvases/${library}/library/publish`, {})).status).toBe(200)
      await rpc(tool, { canvas_id: tool === 'sync_component' ? app : library })
      const chipNow = (await canvasOf(app)).components.find((def) => def.name === 'Chip')!
      expect(chipNow.template.includes('New sample chip')).toBe(round === 0)
      const flow = await unchanged()

      /* what is stored: an edit elsewhere in the frame writes it whole */
      await rpc('edit_frame_html', { frame_id: flow.id, old_str: '</h1><', new_str: '!</h1><' })
      await unchanged()
      expect(await rpc('get_frame', { frame_id: flow.id })).not.toContain('overrides=')
    }

    /* the app's next import shows in the frame placing its screen */
    await importStories(app, 6007, [planner('<p>Third errand</p>')])
    await expect
      .poll(async () => screens((await canvasOf(app)).frames.find((frame) => frame.name === 'Flow')!.html)[0])
      .toContain('Third errand')
  })
})
