import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot.ts'
import { extractComponentCss } from '../shared/componentCss.ts'
import { contextOfDefs, expandUses, findMarked } from '../shared/componentEngine.ts'
import type { ComponentDef } from '../shared/components.ts'
import { DOOP_ATTR } from '../shared/doopAttrs.ts'
import { composeFrameHtml } from '../shared/frameCompose.ts'
import { useLibraryParts, type LibraryPart } from '../shared/libraryParts.ts'
import { pagePerTest } from './browser.ts'

/*
 * A screen imported from a Storybook, its library parts drawn as captured: styled by the screen's
 * rules first, whatever order the components come in; the library's own only fill in.
 */

const LIBRARY = `.ui-columns { height: 80px; color: rgb(1, 1, 1) }
.ui-columns[data-open="true"] { opacity: 0.5 }
.ui-card { padding: 4px }`
/* as an app loads them: the library's rules, then its own utilities */
const APP = `${LIBRARY}
.screen { width: 600px }
.h-tall { height: 180px }
.p-0 { padding: 0px }`

function component(id: string, markup: string, sheet: string, defs: ComponentDef[] = []): ComponentDef {
  const template = markup.replace('>', ` ${DOOP_ATTR.part}="${id}r">`)
  /* the CSS a write takes from the main's frame: its nested instances drawn, as in the frame */
  const drawn = expand(template, defs)
  const root = findMarked(drawn, DOOP_ATTR.part)
    .map(({ el }) => el)
    .find((el) => el.attrs.some((attr) => attr.name === DOOP_ATTR.part && attr.value === `${id}r`))!
  const { css, rawCss } = extractComponentCss(sheet, root, id)
  return {
    id,
    name: id,
    description: '',
    template,
    css,
    rawCss,
    head: [],
    props: [],
    slots: [],
    history: [],
    rev: 1,
    mainFrameId: null,
    createdAt: 0,
    updatedAt: 0,
    updatedBy: 'Tester',
  }
}

function expand(html: string, defs: ComponentDef[]): string {
  return expandUses(
    html,
    contextOfDefs(() => defs),
    [],
    0,
    { final: true },
  )
}

const columns = component('columns', '<div class="ui-columns">x</div>', LIBRARY)
const card = component('card', '<section class="ui-card">x</section>', LIBRARY)

const partOf = (def: ComponentDef): LibraryPart => ({
  id: def.id,
  name: def.name,
  canvasId: 'library',
  template: def.template,
  props: def.props,
  marker: { classes: [`ui-${def.id}`] },
})

/** The app's screen: a Columns inside a Card, each given a utility class by the app. */
const imported = useLibraryParts(
  '<main class="screen"><section class="ui-card p-0"><div class="ui-columns h-tall">x</div></section></main>',
  [partOf(columns), partOf(card)],
)
const screen = component('screen', imported.html, APP, [columns, card])
const DEFS = [columns, card, screen]

const page = (body: string) => `<!doctype html><html><head></head><body>${body}</body></html>`
const compose = (body: string, components = DEFS) =>
  composeFrameHtml(page(body), { tokens: [], themes: [], components })

describe.skipIf(!findBrowserPath())('library parts drawn as captured', () => {
  const pages = pagePerTest()

  const styles = async (html: string, selector: string) => {
    const view = await pages.open()
    await view.setContent(html)
    return view.$$eval(selector, (els) =>
      els.map((el) => {
        const { height, paddingTop, color } = getComputedStyle(el)
        return { height, paddingTop, color }
      }),
    )
  }

  it('is a screen holding one captured part inside another', () => {
    expect(Object.fromEntries(imported.used)).toEqual({ columns: 1, card: 1 })
  })

  /* the order the components come in decides nothing */
  it.each([
    ['library first', DEFS],
    ['screen first', [screen, card, columns]],
  ])('look as the app drew them: %s', async (_, components) => {
    const html = compose(expand('<doop-use component="screen"></doop-use>', DEFS), components)
    const [part] = await styles(html, '.ui-columns')
    expect(part).toMatchObject({ height: '180px', color: 'rgb(1, 1, 1)' })
    const [outer] = await styles(html, '.ui-card')
    expect(outer).toMatchObject({ paddingTop: '0px' })
  })

  it('leaves the component’s other instances in the same frame their own rules', async () => {
    const html = compose(
      expand('<doop-use component="screen"></doop-use><doop-use component="columns"></doop-use>', DEFS),
    )
    const parts = await styles(html, '.ui-columns')
    expect(parts.map((part) => part.height)).toEqual(['180px', '80px'])
  })

  it('take from the library what the screen has no rule for', async () => {
    /* an import can lose a declaration, and a part can be placed in a frame without its screen */
    const bare = { ...screen, css: screen.css.replace('height: 80px; color: rgb(1, 1, 1)', '') }
    const html = compose(expand('<doop-use component="screen"></doop-use>', [columns, card, bare]), [
      columns,
      card,
      bare,
    ])
    expect((await styles(html, '.ui-columns'))[0]).toMatchObject({ height: '180px', color: 'rgb(1, 1, 1)' })
    const alone = imported.html.match(/<doop-use component="card"[^]*<\/doop-use>/)![0]
    expect((await styles(compose(expand(alone, DEFS)), '.ui-columns'))[0]!.height).toBe('80px')
  })

  it('look the same in the screen’s own main, whose rules are the frame’s', async () => {
    const drawn = expand(screen.template, DEFS)
    const main = `<!doctype html><html><head>\n<style data-doop-component-source="screen">\n${APP}\n</style>\n</head><body>${drawn}</body></html>`
    const html = composeFrameHtml(main, { tokens: [], themes: [], components: DEFS })
    expect((await styles(html, '.ui-columns'))[0]).toMatchObject({ height: '180px' })
    expect((await styles(html, '.ui-card'))[0]).toMatchObject({ paddingTop: '0px' })
  })

  it('keep what the library gives them under a frame’s own reset', async () => {
    const spaced = { ...columns, css: `${columns.css}\n:where([data-doop-instance="columns"]) { padding-top: 16px }` }
    const defs = [spaced, card, screen]
    const source = page(expand('<doop-use component="screen"></doop-use>', defs)).replace(
      '<head>',
      '<head><style>* { padding: 0 }</style>',
    )
    const shown = composeFrameHtml(source, { tokens: [], themes: [], components: defs })
    expect((await styles(shown, '.ui-columns'))[0]).toMatchObject({ height: '180px', paddingTop: '16px' })
  })

  it('are told from a screen that only keeps a hidden one', async () => {
    const hidden =
      '{&quot;k&quot;:{&quot;hidden&quot;:true,&quot;use&quot;:{&quot;parts&quot;:{&quot;r&quot;:{&quot;captured&quot;:true}}}}}'
    const drawn = expand('<doop-use component="screen"></doop-use>', DEFS)
    const html = compose(drawn.replace(/(data-doop-instance="screen")/, `$1 data-doop-overrides="${hidden}"`))
    expect((await styles(html, '.ui-card'))[0]).toMatchObject({ paddingTop: '0px' })
    expect((await styles(html, '.ui-columns'))[0]).toMatchObject({ height: '180px' })
  })
})
