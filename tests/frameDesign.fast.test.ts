import { describe, expect, it } from 'vitest'
import type { ComponentDef } from '../shared/components.ts'
import { fontFaceRule, withFontFaces, type CustomFont } from '../shared/fonts.ts'
import { withCanvasSupplies } from '../shared/frameCommands.ts'
import { composeFrameHtml } from '../shared/frameCompose.ts'
import { sameDesign, type DesignSources } from '../shared/frameDesign.ts'
import { isDesignChange } from '../shared/frameFields.ts'
import { withWebFontLinks } from '../shared/webFonts.ts'

/**
 * What of a frame's document is Doop's and what is its author's: a write that moves only the
 * first is no design change (sign-off stands), one that moves the second is.
 */

const font = (id: string, family = 'Brand Sans', weight = '400'): CustomFont => ({
  id,
  family,
  weight,
  style: 'normal',
  format: 'woff2',
  url: `https://doop.test/a/${id}.woff2`,
  fileName: `${id}.woff2`,
  size: 1,
  createdAt: 1,
})
const BRAND = font('brand')
const BOLD = font('bold', 'Brand Sans', '700')
const from = (fonts: CustomFont[] = [BRAND]): DesignSources => ({ components: [], fonts })
const PAGE = `<!doctype html><html><head><title>x</title></head><body><h1 style="font-family:'Brand Sans', Inter">Hi</h1></body></html>`
const FACED = withFontFaces(PAGE, [BRAND])

describe('the library’s faces', () => {
  it('are Doop’s: a block added, one more face in it, a face the library replaced', () => {
    expect(FACED).toContain('data-doop-fonts')
    expect(sameDesign(FACED, PAGE, from())).toBe(true)
    expect(sameDesign(withFontFaces(FACED, [BRAND, BOLD]), FACED, from([BRAND, BOLD]))).toBe(true)
    const uploadedAgain = font('brand2')
    expect(sameDesign(withFontFaces(FACED, [uploadedAgain]), FACED, from([uploadedAgain]))).toBe(true)
    /* an older version put back, with only the face the library has now */
    expect(sameDesign(withFontFaces(PAGE, [uploadedAgain]), FACED, from([uploadedAgain]))).toBe(true)
  })

  it('are the same however a browser wrote the marker', () => {
    expect(sameDesign(FACED.replace('data-doop-fonts', 'data-doop-fonts=""'), PAGE, from())).toBe(true)
  })

  it('do not hide an edit that arrives with them', () => {
    expect(sameDesign(FACED.replace('Hi', 'Hello'), PAGE, from())).toBe(false)
  })

  it('do not hide a face or a rule of the author’s, in the managed block or out of it', () => {
    const own = fontFaceRule(font('own', 'Own Sans'))
    expect(sameDesign(FACED.replace('</style>', `${own}\n</style>`), PAGE, from())).toBe(false)
    expect(sameDesign(FACED.replace('</style>', 'h1{color:red}\n</style>'), FACED, from())).toBe(false)
    expect(sameDesign(PAGE.replace('</head>', `<style>${own}</style></head>`), PAGE, from())).toBe(false)
    expect(sameDesign(FACED.replace(BRAND.url, 'https://doop.test/a/other.woff2'), FACED, from())).toBe(false)
    expect(sameDesign(FACED.replace('<style data', '<style media="print" data'), FACED, from())).toBe(false)
  })

  it('are missed when the library can no longer give them', () => {
    expect(sameDesign(PAGE, FACED, from())).toBe(true)
    expect(sameDesign(PAGE, FACED, from([]))).toBe(false)
  })
})

describe('the rest of what the canvas supplies', () => {
  it('counts the hosted-font link as Doop’s in its own form only', () => {
    const linked = withWebFontLinks(PAGE)
    expect(linked).toContain('data-doop-webfonts')
    expect(sameDesign(linked, PAGE, from())).toBe(true)
    /* the library gained the family: the link goes, its face comes */
    const inter = font('inter', 'Inter')
    expect(
      sameDesign(withCanvasSupplies(linked, { ...from([inter]), tokens: [], themes: [] }), linked, from([inter])),
    ).toBe(true)
    expect(sameDesign(linked.replace('100..900', '400..500'), linked, from())).toBe(false)
  })

  it('counts Doop’s copy of a hotlinked icon as the icon', () => {
    const icon = (src: string) => PAGE.replace('</body>', `<img src="${src}"></body>`)
    const hotlink = icon('https://api.iconify.design/mdi/home.svg')
    const hosted = icon('https://doop.test/icons/iconify/mdi/home.svg')
    expect(sameDesign(hosted, hotlink, { ...from(), iconOrigin: 'https://doop.test' })).toBe(true)
    expect(sameDesign(hosted.replace('home', 'cog'), hotlink, { ...from(), iconOrigin: 'https://doop.test' })).toBe(
      false,
    )
  })

  it('counts the token block and component stylesheets as Doop’s, but not a main’s own in both', () => {
    const def = {
      id: 'c1',
      name: 'Card',
      template: '<div class="card"></div>',
      css: '.card{padding:4px}',
      head: [],
    } as unknown as ComponentDef
    const token = {
      name: '--ink',
      type: 'color' as const,
      value: '#111111',
      order: 0,
      updatedAt: 0,
      updatedBy: 'test',
    }
    const source = PAGE.replace('</body>', '<div data-doop-instance="c1" style="color:var(--ink)"></div></body>')
    const composed = composeFrameHtml(source, { tokens: [token], themes: [], components: [def] })
    expect(composed).toContain('data-doop-tokens')
    expect(composed).toContain('data-doop-component-css')
    const sources = { ...from(), components: [def] }
    expect(sameDesign(source, composed, sources)).toBe(true)
    expect(sameDesign(composed.replace('padding:4px', 'padding:8px'), composed, sources)).toBe(true)
    const main = composed.replace('data-doop-instance="c1"', 'data-doop-component="c1"')
    expect(sameDesign(main.replace('padding:4px', 'padding:8px'), main, sources)).toBe(false)
  })
})

it('a size, or HTML with nothing said of the canvas, is a design change', () => {
  const before = { html: PAGE, width: 640, height: 480 }
  expect(isDesignChange({ html: FACED }, before, from())).toBe(false)
  expect(isDesignChange({ html: FACED, width: 641 }, before, from())).toBe(true)
  expect(isDesignChange({ html: FACED }, before)).toBe(true)
})
