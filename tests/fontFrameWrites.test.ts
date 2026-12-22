import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Actor } from '../shared/types'
import { withFontFaces, type CustomFont } from '../shared/fonts'

const versions = vi.hoisted(() => new Map<string, { id: string }>())

/* Frame writes mirror into Postgres and broadcast; only the saved HTML
   matters here. The idle sweep runs on the test clock. */
vi.mock('../server/db/persist.ts', () => ({
  saveToken: () => {},
  deleteToken: () => {},
  saveTask: () => {},
  saveFeedback: () => {},
  saveComment: () => {},
  readComments: async () => [],
  hasOpenAgentComments: async () => false,
  saveActivity: () => {},
  saveDecision: () => {},
  saveProposal: () => {},
  saveCanvas: () => {},
  refreshAssetRefs: () => {},
  saveFrame: () => {},
  saveFrameVersion: (version: { id: string }) => void versions.set(version.id, version),
  getFrameVersion: async (_frameId: string, id: string) => versions.get(id),
}))

const BRAND: CustomFont = {
  id: 'f1',
  family: 'Brand Sans',
  weight: '400',
  style: 'normal',
  format: 'woff2',
  url: 'https://doop.test/a/brand.woff2',
  fileName: 'brand.woff2',
  size: 1,
  createdAt: 1,
}
/* uploaded in the course of a test */
const LATER: CustomFont = { ...BRAND, id: 'f2', family: 'Later Sans', url: 'https://doop.test/a/later.woff2' }
const library = [BRAND]
vi.mock('../server/fonts.ts', () => ({ fontsForCanvas: () => library }))

vi.useFakeTimers({ now: 1_000_000 })
const actions = await import('../server/actions.ts')
const { store } = await import('../server/store.ts')
/* idle streams settle through the canvas write entry, as the server wires it at boot */
const { runCanvasWrite, wireCanvasWrites } = await import('../server/canvasWrites.ts')
wireCanvasWrites()
actions.startFramePlayback()

/**
 * A frame write that names a library family gets that family's @font-face —
 * on a one-shot create, at the end of an append stream, and when a stream is
 * left unfinished and the idle sweep closes it.
 */

const agent: Actor = { name: 'Claude', kind: 'agent', color: '#e5533c' }
const DESIGN = `<!doctype html><html><head></head><body><h1 style="font-family:'Brand Sans'">Hi</h1>`
/* a fragment: create_frame takes one, and agents stream one */
const FRAGMENT = `<h1 style="font-family:'Brand Sans'">Hi</h1>`
/* a document with no head or body tag yet: nothing can be placed until one arrives */
const HEADLESS = `<!doctype html><html lang="en">${FRAGMENT}`

/* what open canvases are sent: the frame HTML each frame:updated carried */
const sent: { frameId: string; html: string }[] = []
actions.wire(
  (_canvasId, msg) => {
    if (msg.type === 'frame:updated') sent.push({ frameId: msg.frame.id, html: msg.frame.html ?? '' })
  },
  () => {},
)

describe('library faces on frame writes', () => {
  it('adds them on create', () => {
    const canvasId = store.createCanvas('fonts', 'kevin').id
    const frame = actions.createFrame(canvasId, { name: 'Hero', html: `${DESIGN}</body></html>` }, agent)!
    expect(store.getFrame(frame.id)!.html).toContain(BRAND.url)
  })

  it('links a hosted family the design names, next to the library faces', () => {
    const canvasId = store.createCanvas('fonts', 'kevin').id
    const html = `${DESIGN}<p style="font-family: 'Space Grotesk', sans-serif">x</p></body></html>`
    const frame = actions.createFrame(canvasId, { name: 'Hero', html }, agent)!
    const saved = store.getFrame(frame.id)!.html
    expect(saved).toContain(BRAND.url)
    expect(saved).toContain('data-doop-webfonts')
    expect(saved).toContain('family=Space+Grotesk:')
    /* an uploaded family is never also linked from Google Fonts */
    expect(saved).not.toContain('family=Brand+Sans')
  })

  it('finds a family named only through a font token', () => {
    const canvasId = store.createCanvas('fonts', 'kevin').id
    const human: Actor = { name: 'Kevin', kind: 'user', color: '#2743ee' }
    actions.createTokens(
      canvasId,
      [{ name: '--font-body', type: 'fontFamily', value: '"Brand Sans", sans-serif' }],
      human,
    )
    const frame = actions.createFrame(
      canvasId,
      { name: 'Hero', html: '<html><head></head><body style="font-family:var(--font-body)">Hi</body></html>' },
      agent,
    )!
    expect(store.getFrame(frame.id)!.html).toContain(BRAND.url)
    /* and a token change to a hosted family links it */
    actions.setTokens(canvasId, [{ name: '--font-body', value: '"Space Grotesk", sans-serif' }], human)
    expect(store.getFrame(frame.id)!.html).toContain('family=Space+Grotesk:')
  })

  it('adds them from the first chunk of a stream once its head is in, once', () => {
    const canvasId = store.createCanvas('fonts', 'kevin').id
    const frame = actions.createFrame(canvasId, { name: 'Hero' }, agent)!
    sent.length = 0
    actions.appendFrameHtml(frame.id, DESIGN, agent, { start: true })
    /* a mid-stream screenshot renders the store; viewers render what they are sent */
    expect(store.getFrame(frame.id)!.html).toContain(BRAND.url)
    expect(sent.at(-1)?.html).toContain(BRAND.url)
    actions.appendFrameHtml(frame.id, '</body></html>', agent, { done: true })
    expect(store.getFrame(frame.id)!.html.split(BRAND.url)).toHaveLength(2)
  })

  it('adds them from the first chunk of a streamed fragment, once', () => {
    const canvasId = store.createCanvas('fonts', 'kevin').id
    const frame = actions.createFrame(canvasId, { name: 'Hero' }, agent)!
    sent.length = 0
    actions.appendFrameHtml(frame.id, `<style>h1{margin:0}</style>${FRAGMENT}`, agent, { start: true })
    expect(store.getFrame(frame.id)!.html).toContain(BRAND.url)
    expect(sent.at(-1)?.html).toContain(BRAND.url)
    actions.appendFrameHtml(frame.id, `<p style="font-family: 'Space Grotesk'">x</p>`, agent)
    expect(store.getFrame(frame.id)!.html.split('data-doop-webfonts')).toHaveLength(2)
    actions.appendFrameHtml(frame.id, '<footer>end</footer>', agent, { done: true })
    const saved = store.getFrame(frame.id)!.html
    expect(saved.split(BRAND.url)).toHaveLength(2)
    expect(saved.split('data-doop-webfonts')).toHaveLength(2)
  })

  it('adds them when an unfinished stream goes idle', async () => {
    const canvasId = store.createCanvas('fonts', 'kevin').id
    const frame = actions.createFrame(canvasId, { name: 'Hero' }, agent)!
    actions.appendFrameHtml(frame.id, HEADLESS, agent, { start: true })
    expect(store.getFrame(frame.id)!.html).not.toContain(BRAND.url)
    sent.length = 0
    await vi.advanceTimersByTimeAsync(31_000)
    expect(store.getFrame(frame.id)!.html).toContain(BRAND.url)
    /* and open canvases are sent the document with the faces, not just the store */
    expect(sent.some((m) => m.frameId === frame.id && m.html.includes(BRAND.url))).toBe(true)
  })

  it('never sends viewers a script the stream left unfinished', async () => {
    const canvasId = store.createCanvas('fonts', 'kevin').id
    const frame = actions.createFrame(canvasId, { name: 'Hero' }, agent)!
    actions.appendFrameHtml(frame.id, `${HEADLESS}<script>document.body.innerHTML = ''; // and then`, agent, {
      start: true,
    })
    sent.length = 0
    await vi.advanceTimersByTimeAsync(31_000)
    const last = sent.filter((m) => m.frameId === frame.id).at(-1)!
    expect(last.html).toContain(BRAND.url)
    expect(last.html).not.toContain('<script>')
    /* the store keeps what the agent actually sent */
    expect(store.getFrame(frame.id)!.html).toContain('<script>')
  })
})

/* A font joins the library after a frame naming it was signed off: the frame's next write brings
   the faces in, whoever makes it, and nobody has changed the design. */
describe('sign-off, when a write brings in a font uploaded since', () => {
  const human: Actor = { name: 'Kevin', kind: 'user', color: '#2743ee' }
  const SCREEN = `<!doctype html><html><head></head><body><h1 style="font-family:'Later Sans'">Hi</h1></body></html>`
  afterEach(() => void library.splice(1))

  function signedOff() {
    const canvasId = store.createCanvas('sign-off', 'kevin').id
    const { id } = actions.createFrame(canvasId, { name: 'Hero', html: SCREEN }, human)!
    actions.setFrameApproval(id, true, { id: 'kevin', name: 'Kevin' })
    library.push(LATER)
    const frame = () => store.getFrame(id)!
    /* what PATCH /api/frames/:id runs: every save of a person's browser, and a script's */
    const save = (patch: { html?: string; width?: number }) =>
      runCanvasWrite(canvasId, { type: 'write-frame', frameId: id, patch, actor: human })
    return { canvasId, id, frame, save }
  }

  it('stands when a person saves the frame as it is', async () => {
    const { frame, save } = signedOff()
    await save({ html: frame().html })
    expect(frame().html).toContain(LATER.url)
    expect(frame().approval).toMatchObject({ status: 'ready_for_dev' })
    expect(frame().approval?.reopened).toBeUndefined()
  })

  it('stands when an agent’s edit changes nothing else, or it streams the same design whole', async () => {
    const { canvasId, id, frame } = signedOff()
    const edit = {
      type: 'edit-frame-html',
      frameId: id,
      find: 'Hi',
      replace: 'Hi',
      actor: agent,
      inline: 'mcp',
    } as const
    await runCanvasWrite(canvasId, edit)
    expect(frame().html).toContain(LATER.url)
    expect(frame().approval?.status).toBe('ready_for_dev')
    actions.appendFrameHtml(id, SCREEN, agent, { start: true, done: true })
    expect(frame().approval?.status).toBe('ready_for_dev')
  })

  it('follows a component property edit, whose row was stored as reopened', () => {
    const { id, frame } = signedOff()
    const html = withFontFaces(SCREEN, library)
    const adopted = { updatedAt: frame().updatedAt + 1, stored: true, property: true }
    actions.updateFrame(id, { html }, human, { adopted })
    expect(frame().approval?.status).toBe('needs_review')
  })

  it('goes back to review for an edit or a new size that arrives with the font', async () => {
    const edited = signedOff()
    await edited.save({ html: SCREEN.replace('Hi', 'Hello') })
    expect(edited.frame().html).toContain(LATER.url)
    expect(edited.frame().approval).toMatchObject({ status: 'needs_review', reopened: true })
    library.splice(1)
    const resized = signedOff()
    await resized.save({ html: SCREEN, width: 900 })
    expect(resized.frame().approval?.status).toBe('needs_review')
  })

  it('goes back to review for a face or a style of the author’s own', async () => {
    const own = '<style>@font-face{font-family:"Own";src:url("/own.woff2")}</style>'
    for (const css of [own, '<style>h1{color:red}</style>']) {
      const { frame, save } = signedOff()
      await save({ html: SCREEN.replace('</head>', `${css}</head>`) })
      expect(frame().approval?.status).toBe('needs_review')
      library.splice(1)
    }
  })

  it('stands when a restored version differs only by the font', async () => {
    const { canvasId, id, frame, save } = signedOff()
    versions.clear()
    await save({ html: SCREEN })
    /* the write is a write: who made it, and the document it replaced, are on record */
    expect(frame().updatedBy).toBe('Kevin')
    const [version] = [...versions.keys()]
    const restored = await runCanvasWrite(canvasId, {
      type: 'restore-version',
      frameId: id,
      versionId: version!,
      actor: human,
    })
    expect(restored).toBeTruthy()
    expect(frame().html).toContain(LATER.url)
    expect(frame().approval?.status).toBe('ready_for_dev')
  })
})
