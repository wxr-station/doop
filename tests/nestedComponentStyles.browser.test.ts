import type { Page } from 'puppeteer-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../server/db/persist.ts', () => ({
  saveCanvas: () => {},
  refreshAssetRefs: () => {},
  saveFrame: () => {},
  saveActivity: () => {},
  saveFrameVersion: () => {},
  saveTask: () => {},
  saveComponent: () => {},
  deleteComponent: () => {},
}))

import * as actions from '../server/actions.ts'
import { blankComponent } from '../server/components.ts'
import { findBrowserPath } from '../server/screenshot.ts'
import { store } from '../server/store.ts'
import { DOOP_ATTR } from '../shared/doopAttrs.ts'
import { composeFrameHtml } from '../shared/frameCompose.ts'
import type { Actor } from '../shared/types.ts'
import { pagePerTest } from './browser.ts'
import { renderedHtml } from './rendered.ts'

const actor = { name: 'Tester', kind: 'user', color: '#000', clientId: 'x' } as unknown as Actor

/* one utility sheet on every main's frame, as an app's pages share one */
const UTILITIES = `.hidden { display: none }
.block { display: block }
.h-tall { height: 180px }
.columns { height: 80px }
@media (min-width: 768px) { .md\\:flex { display: flex } }`

/** Which of two rules of the same weight wins between a component and one nested in it: composed
 *  from definitions the write pipeline made, as a frame of the outer one shows them. */
describe.skipIf(!findBrowserPath())('a component and one nested in it, styled by the same utilities', () => {
  const pages = pagePerTest()
  let page: Page
  let canvasId: string

  beforeEach(async () => {
    page = await pages.open()
    await page.setViewport({ width: 1200, height: 800 })
    canvasId = store.createCanvas('nested styles').id
  })

  const frame = (name: string, css: string, body: string) => {
    const { id } = actions.createFrame(canvasId, { name, html: '' }, actor)!
    actions.updateFrame(
      id,
      { html: `<!doctype html><html><head><style>${css}</style></head><body>${body}</body></html>` },
      actor,
    )
    return id
  }

  /** A component made from this markup, whose root carries `MAIN`. */
  const MAIN = 'data-main'
  const component = (name: string, markup: string, css = UTILITIES) => {
    const def = blankComponent({ name, by: 'Tester' })
    store.saveComponent(canvasId, def)
    const frameId = frame(name, css, markup.replace(MAIN, `${DOOP_ATTR.component}="${def.id}"`))
    return { frameId, get: () => store.getComponents(canvasId).find((candidate) => candidate.id === def.id)! }
  }

  /** The computed value on the element `selector` finds in a frame holding one Screen. */
  const shown = async (selector: string, property: 'display' | 'height') => {
    const source = renderedHtml(frame('Page', '', '<doop-use component="Screen"></doop-use>')) as string
    await page.setContent(
      composeFrameHtml(source, { tokens: [], themes: [], components: store.getComponents(canvasId) }),
    )
    return page.$eval(selector, (el, property) => getComputedStyle(el)[property], property)
  }

  const nav = () => component('Nav', `<nav ${MAIN} class="hidden md:flex"><a class="hidden md:flex">Home</a></nav>`)

  it('leaves the nested part its own responsive styles', async () => {
    nav()
    component('Screen', `<main ${MAIN}><p class="hidden">x</p><doop-use component="Nav"></doop-use></main>`)
    expect(await shown('nav', 'display')).toBe('flex')
    expect(await shown('nav a', 'display')).toBe('flex')
    expect(await shown('main > p', 'display')).toBe('none')
  })

  it('leaves them to a part nested in the slot of another', async () => {
    nav()
    component('Card', `<section ${MAIN}><div data-doop-slot="body"></div></section>`)
    component(
      'Screen',
      `<main ${MAIN}><p class="hidden">x</p><doop-use component="Card"><doop-use component="Nav"></doop-use></doop-use></main>`,
    )
    expect(await shown('nav', 'display')).toBe('flex')
    expect(await shown('nav a', 'display')).toBe('flex')
  })

  it('styles a nested part by a class it gives it', async () => {
    component('Columns', `<div ${MAIN} class="columns"><i class="h-tall">x</i></div>`)
    component(
      'Screen',
      `<main ${MAIN}><p class="h-tall">x</p><doop-use component="Columns" class="h-tall"></doop-use></main>`,
    )
    expect(await shown('.columns', 'height')).toBe('180px')
  })

  it('styles its own content in a nested part’s slot', async () => {
    component('Card', `<section ${MAIN}><b class="hidden">x</b><div data-doop-slot="body"></div></section>`)
    component(
      'Screen',
      `<main ${MAIN}><p class="hidden">x</p><doop-use component="Card"><em class="hidden">x</em></doop-use></main>`,
    )
    expect(await shown('em', 'display')).toBe('none')
  })

  it('still reaches a nested part whose component has no such rule', async () => {
    component('Nav', `<nav ${MAIN} class="hidden">x</nav>`, '')
    component('Screen', `<main ${MAIN}><p class="hidden">x</p><doop-use component="Nav"></doop-use></main>`)
    expect(await shown('nav', 'display')).toBe('none')
  })

  it('styles an inner element of a nested part by a class it gives it', async () => {
    component(
      'Columns',
      `<div ${MAIN}><i class="h-tall">x</i><div class="columns" ${DOOP_ATTR.part}="colm">x</div></div>`,
    )
    const overrides = JSON.stringify({ colm: { attrs: { class: 'columns h-tall' } } }).replace(/"/g, '&quot;')
    component(
      'Screen',
      `<main ${MAIN}><p class="h-tall">x</p><doop-use component="Columns" overrides="${overrides}"></doop-use></main>`,
    )
    expect(await shown('.columns', 'height')).toBe('180px')
  })

  it('leaves alone an element the nested part shows only under some props', async () => {
    const def = nav().get()
    /* as it stands in the definition: a condition the outer main does not meet draws nothing there */
    const link = `<a class="hidden md:flex" id="promo" ${DOOP_ATTR.part}="prom" ${DOOP_ATTR.if}="promo">New</a>`
    store.saveComponent(canvasId, {
      ...def,
      template: def.template.replace('</nav>', `${link}</nav>`),
      props: [{ name: 'promo', type: 'boolean', default: 'false' }],
    })
    component(
      'Screen',
      `<main ${MAIN}><p class="hidden">x</p><doop-use component="Nav" promo="true"></doop-use></main>`,
    )
    expect(await shown('#promo', 'display')).toBe('flex')
  })

  it('leaves alone a rule the nested part took on after the outer component was saved', async () => {
    const inner = component('Nav', `<nav ${MAIN} class="plain">x</nav>`)
    component('Screen', `<main ${MAIN}><p class="hidden">x</p><doop-use component="Nav"></doop-use></main>`)
    const main = (renderedHtml(inner.frameId) as string).replace('class="plain"', 'class="hidden md:flex"')
    actions.updateFrame(inner.frameId, { html: main }, actor)
    expect(await shown('nav', 'display')).toBe('flex')
  })

  it('keeps its theme on a nested part that has only the plain rule', async () => {
    const plain = '.btn { height: 10px }'
    component('Button', `<button ${MAIN} class="btn">x</button>`, plain)
    component(
      'Screen',
      `<main ${MAIN}><p class="btn">x</p><doop-use component="Button"></doop-use></main>`,
      `${plain} html.dark .btn { height: 20px }`,
    )
    await shown('button', 'height')
    await page.evaluate(() => document.documentElement.classList.add('dark'))
    expect(await page.$eval('button', (el) => getComputedStyle(el).height)).toBe('20px')
  })

  it('stores each component’s rules as they were written', () => {
    nav()
    const screen = component(
      'Screen',
      `<main ${MAIN}><p class="hidden">x</p><doop-use component="Nav"></doop-use></main>`,
    )
    expect(screen.get().css).not.toContain(':not(')
  })
})
