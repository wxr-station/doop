import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot.ts'
import { fixtureUrl, pagePerTest } from './browser.ts'
import { acquireComponent, type StoryTab } from '../shared/storybookAcquire.ts'
import { storybookPage, CAPTURE_ROOT_ATTR, type StoryCommand } from '../shared/storybookCapture.ts'
import { buildKit } from '../shared/storybookKit.ts'

/*
 * The in-page half of the Storybook import, in Chromium, against a preview played by
 * tests/fixtures/iframe.html: reading props from the story store, re-rendering through the
 * channel, capturing from the CSSOM, stepping past decorators, dark through the theme global.
 */

describe.skipIf(!findBrowserPath())('capturing a Storybook story', () => {
  const pages = pagePerTest()
  let page: Page

  beforeEach(async () => {
    page = await pages.open()
  })

  const tab = (): StoryTab => ({
    async open(url) {
      await page.goto(url, { waitUntil: 'load' })
    },
    run: (command: StoryCommand) => page.evaluate(storybookPage, { command, rootAttr: CAPTURE_ROOT_ATTR }),
    async screenshot() {
      const root = await page.$(`[${CAPTURE_ROOT_ATTR}]`)
      return root ? Buffer.from(await root.screenshot({ type: 'png' })) : undefined
    },
    async colorScheme(dark) {
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }])
    },
  })

  const component = {
    title: 'UI/Button',
    name: 'Button',
    baseStoryId: 'ui-button--default',
    stories: [{ id: 'ui-button--default', name: 'Default' }],
  }

  it('reads the props, renders each value and dark, and captures the button past its decorator', async () => {
    const base = new URL(fixtureUrl(''))
    const capture = await acquireComponent(tab(), base, component)

    expect(capture.description).toBe('The button for every action.')
    expect(capture.props.map((p) => `${p.name}:${p.options.join('|')}=${p.default}`)).toEqual([
      'variant:solid|ghost=solid',
      'size:md|sm=md',
      'disabled:false|true=false',
    ])
    expect(capture.texts).toEqual([{ name: 'label', arg: 'label', value: 'Save changes', description: 'What it says' }])
    expect(capture.variants.map((v) => `${v.prop}=${v.value}`)).toEqual(['variant=ghost', 'size=sm', 'disabled=true'])

    /* the decorator is gone, the generated ids too */
    expect(capture.base.html).toMatch(/^<button class="btn btn-solid h-9/)
    expect(capture.base.html).not.toContain('radix-')
    /* CSSOM rules, CSS-in-JS ones included, and only the ones that apply */
    const css = capture.base.rules.join('\n')
    expect(css).toContain('letter-spacing: 0.5px')
    expect(css).toContain(String.raw`.\[\&_svg\]\:w-4 svg`)
    expect(css).not.toContain('unused-elsewhere')
    expect(css).not.toContain('#storybook-root')
    expect(capture.base.vars).toMatchObject({ '--primary': '#0177d3', '--radius': '8px' })
    expect(capture.darkVars).toEqual({ '--primary': '#7cc4ff' })
    expect(capture.screenshot).toBeTruthy()

    const kit = buildKit([capture])
    const built = kit.components[0]!
    /* as the CSSOM serializes it: `background: transparent` is all initial values */
    expect(built.css).toContain('.sb-root[data-variant="ghost"] { color: var(--primary); background: 0px 0px; }')
    expect(built.css).toContain(
      '.sb-root[data-variant="solid"] { background: var(--primary); color: rgb(255, 255, 255); }',
    )
    expect(built.css).toContain('.sb-root[data-size="sm"] { height: 28px; }')
    expect(built.css).toContain('.btn:hover { filter: brightness(1.1); }')
    expect(built.css).not.toContain('padding: 20px')
    expect(built.html).toContain('data-doop-prop="label"')
    expect(kit.tokens).toEqual([
      { name: '--primary', type: 'color', value: '#0177d3', themes: { dark: '#7cc4ff' } },
      { name: '--radius', type: 'radius', value: '8px' },
    ])
  })

  it('keeps an inherited story font through a tag reset and lets a variant change it', async () => {
    const capture = await acquireComponent(tab(), new URL(fixtureUrl('')), component)
    capture.base.text['font-family'] = 'Georgia, serif'
    capture.base.rules.push('button, span { font-family: inherit; }', '.btn-ghost { font-family: monospace; }')
    const built = buildKit([capture]).components[0]!
    await page.setContent(`<style>${built.css}</style>${built.html}`)
    const family = () => page.$eval('.label', (label) => getComputedStyle(label).fontFamily)
    expect(await family()).toBe('Georgia, serif')
    await page.$eval('.sb-root', (root) => root.setAttribute('data-variant', 'ghost'))
    expect(await family()).toBe('monospace')
  })

  describe('a shorthand holding a var(), then one of its longhands (blank in the CSSOM)', () => {
    /** The rules captured with this sheet on the story's page, and what the capture warned of. */
    const captured = async (add: () => Promise<unknown>) => {
      await tab().open(new URL('iframe.html?id=ui-button--default', fixtureUrl('')).href)
      await add()
      const { base } = await acquireComponent({ ...tab(), open: async () => {} }, new URL(fixtureUrl('')), component)
      return {
        css: base.rules.join('\n'),
        warnings: base.warnings.filter((text) => text.includes('could not be read')),
      }
    }
    const styled = (content: string) => captured(() => page.addStyleTag({ content }))
    const BLANK = /[{;]\s*(?!--)[\w-]+:\s*;/

    it('is read from the sheet’s source, every declaration in its order', async () => {
      const { css, warnings } = await styled(`
        .btn { color: red; border: var(--w) solid var(--ink); border-left: 8px solid blue; }
        .label { font: var(--f); font-size: 12px; padding: var(--p) !important; padding-left: 0 }`)
      expect(css).toContain('.btn { color: red; border: var(--w) solid var(--ink); border-left: 8px solid blue; }')
      expect(css).toContain(
        '.label { font: var(--f); font-size: 12px; padding: var(--p) !important; padding-left: 0px; }',
      )
      expect(css).not.toMatch(BLANK)
      expect(warnings).toEqual([])
    })

    it('is read from a linked sheet, its url()s resolved', async () => {
      const { css, warnings } = await captured(() =>
        page.evaluate(async () => {
          const text = '.btn { background: var(--b); background-image: url(https://a.example/x.png); }'
          const link = Object.assign(document.createElement('link'), { rel: 'stylesheet' })
          link.href = URL.createObjectURL(new Blob([text], { type: 'text/css' }))
          await new Promise((resolve) => {
            link.onload = resolve
            document.head.append(link)
          })
        }),
      )
      expect(css).toContain('background: var(--b); background-image: url("https://a.example/x.png");')
      expect(warnings).toEqual([])
    })

    it('tells rules alike but for the lost value apart, and survives text that looks like CSS', async () => {
      const { css, warnings } = await styled(String.raw`
        /* } .btn { padding: var(--no); padding-left: 0 } " */
        .btn::before { content: "} ; { /* no */"; margin: var(--m); margin-top: 0 }
        .btn { background: url("data:image/svg+xml;utf8,<svg a='{;}'/>") }
        .btn { padding: var(--one); padding-left: 0 }
        @media (min-width: 1px) { @supports (color: red) { .btn { padding: var(--two); padding-left: 0 } } }
        .btn { &:hover { inset: var(--i); top: 0 } }
        .\31 0\:x, .btn:not(.a\{b) { gap: var(--g); row-gap: 1px }`)
      expect(css).toMatch(/content: "\} ; \{ \/\* no \*\/"; margin: var\(--m\); margin-top: 0px;/)
      expect(css.indexOf('padding: var(--one); padding-left: 0px;')).toBeGreaterThan(-1)
      expect(css).toMatch(
        /@media \(min-width: 1px\)\{@supports \(color: red\)\{\.btn \{ padding: var\(--two\); padding-left: 0px; \}/,
      )
      expect(css).toContain('&:hover { inset: var(--i); top: 0px; }')
      expect(css).toContain('gap: var(--g); row-gap: 1px;')
      expect(css).not.toContain('--no')
      expect(css).not.toMatch(BLANK)
      expect(warnings).toEqual([])
    })

    it('is said, and left as the CSSOM has it, when the sheet has no source', async () => {
      const { css, warnings } = await captured(() =>
        page.evaluate(() => {
          const sheet = document.head.appendChild(document.createElement('style')).sheet!
          sheet.insertRule('.btn { color: green; border: var(--w) solid; border-left: 0 }')
        }),
      )
      expect(css).toMatch(BLANK)
      expect(css).toContain('color: green')
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain('.btn')
    })
  })

  it('preserves a root class reset across the capture, including descendant and variant fonts', async () => {
    await tab().open(new URL('iframe.html?id=ui-button--default', fixtureUrl('')).href)
    await page.addStyleTag({
      content:
        '.theme-provider { font-family: Georgia; } .btn, .label { font: inherit; } .btn-ghost { font-family: monospace; }',
    })
    const capture = await acquireComponent({ ...tab(), open: async () => {} }, new URL(fixtureUrl('')), component)
    const built = buildKit([capture]).components[0]!
    await page.setContent(`<style>${built.css}</style>${built.html}`)
    const family = () => page.$eval('.label', (label) => getComputedStyle(label).fontFamily)
    expect(await family()).toBe('Georgia')
    await page.$eval('.sb-root', (root) => root.setAttribute('data-variant', 'ghost'))
    expect(await family()).toBe('monospace')
  })

  it('takes the part a library convention marks where the story draws one, else the story root', async () => {
    const base = new URL(fixtureUrl(''))
    const marked = await acquireComponent(tab(), base, component, { prefer: '.label' })
    expect(marked.base.html).toBe('<span class="label">Save changes</span>')
    expect(marked.variants.find((v) => v.prop === 'variant')?.capture?.html).toBe(
      '<span class="label">Save changes</span>',
    )
    expect(marked.preferred).toBe('.label')
    /* gone at one value: that render is said, the rest stand */
    const tall = await acquireComponent(tab(), base, component, { prefer: '.h-9 .label' })
    expect(tall.variants.find((v) => v.value === 'sm')?.error).toContain('nothing in the story matches')
    expect(tall.variants.find((v) => v.value === 'ghost')?.capture).toBeTruthy()
    const unmarked = await acquireComponent(tab(), base, component, { prefer: '.no-such-part' })
    expect(unmarked.base.html).toMatch(/^<button class="btn btn-solid/)
  })

  it('carries a blob: URL that several rules and a theme variable name as one data: URL', async () => {
    await tab().open(new URL('iframe.html?id=ui-button--default', fixtureUrl('')).href)
    await page.evaluate(() => {
      const tile = URL.createObjectURL(
        new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], { type: 'image/svg+xml' }),
      )
      const style = document.createElement('style')
      style.textContent = `:root { --tile: url("${tile}") } .btn { background-image: url("${tile}") } .label { mask-image: url("${tile}") }`
      document.head.append(style)
    })
    const capture = await acquireComponent({ ...tab(), open: async () => {} }, new URL(fixtureUrl('')), component)
    const css = capture.base.rules.join('\n')
    expect(css).not.toContain('blob:')
    expect(css.match(/data:image\/svg\+xml/g)?.length).toBeGreaterThanOrEqual(2)
    if (capture.base.vars['--tile']) expect(capture.base.vars['--tile']).toContain('data:')
    expect(JSON.stringify(capture.darkVars ?? {})).not.toContain('blob:')
  })

  it('keeps the @property, layered defaults and var-named @keyframes a Tailwind v4 sheet draws with', async () => {
    await tab().open(new URL('iframe.html?id=ui-button--default', fixtureUrl('')).href)
    /* as Tailwind v4 writes it: translate built from two registered properties, one left unset */
    await page.addStyleTag({
      content: String.raw`
        @layer properties;
        @layer theme, base, components, utilities;
        @layer theme { :root { --animate-spin: spin 1s linear infinite; } }
        @layer utilities {
          .-translate-x-1\/2 { --tw-translate-x: calc(1 / 2 * -100%); translate: var(--tw-translate-x) var(--tw-translate-y); }
          .animate-spin { animation: var(--animate-spin); }
          .wobbles { --wobble: wobble 2s linear infinite; animation: var(--wobble); }
        }
        @keyframes spin { to { transform: rotate(360deg); } }
        @media (prefers-reduced-motion: reduce) { @keyframes spin { to { transform: none; } } }
        @keyframes wobble { to { rotate: 3deg; } }
        @keyframes unused-frames { to { opacity: 0; } }
        @scope (.btn) { :scope > .label { letter-spacing: 3px; } }
        @property --tw-translate-x { syntax: "*"; inherits: false; initial-value: 0; }
        @property --tw-translate-y { syntax: "*"; inherits: false; initial-value: 0; }
        @property --tw-unused-prop { syntax: "*"; inherits: false; initial-value: 0; }
        @layer properties {
          @supports (((-webkit-hyphens: none)) and (not (margin-trim: inline))) or ((-moz-orient: inline) and (not (color: rgb(from red r g b)))) {
            *, ::before, ::after, ::backdrop { --tw-translate-x: 0; --tw-translate-y: 0; --tw-unused-prop: 0; }
          }
        }`,
    })
    await page.$eval('.btn', (btn) => btn.classList.add('animate-spin'))
    await page.$eval('.label', (label) => label.classList.add('-translate-x-1/2', 'wobbles'))
    const live = await page.$eval('.label', (label) => getComputedStyle(label).translate)
    expect(live).not.toBe('none')

    const capture = await acquireComponent({ ...tab(), open: async () => {} }, new URL(fixtureUrl('')), component)
    const css = capture.base.rules.join('\n')
    expect(css).toContain('@property --tw-translate-x')
    expect(css).toContain('@property --tw-translate-y')
    /* set by the universal defaults, read by nothing */
    expect(css).not.toContain('@property --tw-unused-prop')
    /* both copies of spin, the conditional one after; wobble through a variable the label sets */
    expect(css.match(/@keyframes spin\b/g)).toHaveLength(2)
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*@keyframes spin/)
    expect(css).toMatch(/@keyframes wobble\b/)
    expect(css).not.toContain('unused-frames')
    expect(css).toMatch(/@scope \(\.btn\)\s*\{\s*:scope > \.label/)

    const built = buildKit([capture]).components[0]!
    /* the defaults unwrapped from the @supports only browsers without @property pass, and first */
    expect(built.css).not.toContain('-webkit-hyphens')
    const rules = built.css.split('\n')
    const defaults = rules.findIndex((rule) => /^\*\s*,/.test(rule))
    expect(defaults).toBeGreaterThan(-1)
    expect(defaults).toBeLessThan(rules.findIndex((rule) => rule.includes('translate: var(--tw-translate-x)')))
    /* the registered properties alone draw it: the universal defaults left out */
    const registered = rules.filter((rule) => !/^\*\s*,/.test(rule)).join('\n')
    await page.setContent(`<style>${registered}</style>${built.html}`)
    expect(await page.$eval('.label', (label) => getComputedStyle(label).translate)).toBe(live)
    expect(await page.$eval('.label', (label) => getComputedStyle(label).animationName)).toBe('wobble')
    expect(await page.$eval('.label', (label) => getComputedStyle(label).letterSpacing)).toBe('3px')
    expect(await page.$eval('.sb-root', (root) => getComputedStyle(root).animationName)).toBe('spin')
    /* registered, so a child does not inherit the label's shift */
    await page.$eval('.label', (label) =>
      label.append(Object.assign(document.createElement('i'), { className: 'child' })),
    )
    expect(
      await page.$eval('.child', (child) => getComputedStyle(child).getPropertyValue('--tw-translate-x').trim()),
    ).toBe('0')
  })

  it('takes the first marked part that paints, past one laid invisibly before it', async () => {
    await tab().open(new URL('iframe.html?id=ui-button--default', fixtureUrl('')).href)
    await page.evaluate(() => {
      const hidden = document.createElement('span')
      hidden.className = 'label'
      hidden.style.cssText = 'position: absolute; inset: 0; opacity: 0'
      hidden.textContent = 'native'
      document.querySelector('#storybook-root')!.prepend(hidden)
    })
    const capture = await acquireComponent({ ...tab(), open: async () => {} }, new URL(fixtureUrl('')), component, {
      prefer: '.label',
    })
    expect(capture.base.html).toBe('<span class="label">Save changes</span>')
  })

  it('takes the marked part that paints nothing as it is, and says so', async () => {
    await tab().open(new URL('iframe.html?id=ui-button--default', fixtureUrl('')).href)
    await page.addStyleTag({ content: '.label { opacity: 0 }' })
    const capture = await acquireComponent({ ...tab(), open: async () => {} }, new URL(fixtureUrl('')), component, {
      prefer: '.label',
    })
    expect(capture.base.html).toBe('<span class="label">Save changes</span>')
    expect(capture.warnings.join('\n')).toContain('does not paint')
  })

  it('captures the selected label at its desktop size on a touch-only renderer', async () => {
    await page.setViewport({ width: 1280, height: 900, hasTouch: true })
    const base = new URL(fixtureUrl(''))
    const capture = await acquireComponent(tab(), base, component, { select: '.label' })
    expect(capture.base.html).toBe('<span class="label">Save changes</span>')
    expect(capture.base.height).toBeGreaterThan(0)
    expect(capture.screenshot).toBeTruthy()
  })
})
