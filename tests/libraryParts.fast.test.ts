import { describe, expect, it } from 'vitest'
import { parseFragment, serializeOuter, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { compactDocument, contextOfDefs, expandUses, findMarked, reconcileInstance } from '../shared/componentEngine.ts'
import { DOOP_ATTR } from '../shared/doopAttrs.ts'
import type { ComponentDef } from '../shared/components.ts'
import { renderedMarkerOf, useLibraryParts, type LibraryPart } from '../shared/libraryParts.ts'
import { markerNamesIt, ownPartSelector } from '../shared/renderedConvention.ts'
import type { ComponentCapture } from '../shared/storybookAcquire.ts'
import type { StoryCapture } from '../shared/storybookCapture.ts'

/*
 * Library parts: a library's marker read from its Storybook captures, and an app's captured screen
 * with those parts written as instances that render exactly the captured markup.
 */

const story = (html: string): StoryCapture => ({
  html,
  rules: [],
  vars: {},
  fontFaces: [],
  text: {},
  width: 80,
  height: 30,
  warnings: [],
})

const buttonCapture: ComponentCapture = {
  title: 'Actions/Button',
  name: 'Button',
  storyId: 'actions-button--default',
  props: [
    { name: 'variant', arg: 'variant', kind: 'enum', options: ['primary', 'ghost'], values: [], default: 'primary' },
    { name: 'full', arg: 'full', kind: 'boolean', options: ['false', 'true'], values: [], default: 'false' },
    { name: 'pressed', arg: 'pressed', kind: 'boolean', options: ['false', 'true'], values: [], default: 'false' },
  ],
  texts: [],
  base: story('<button class="ui-button ui-button--primary" data-variant="primary">Go</button>'),
  variants: [
    {
      prop: 'variant',
      value: 'ghost',
      capture: story('<button class="ui-button ui-button--ghost" data-variant="ghost">Go</button>'),
    },
    {
      prop: 'full',
      value: 'true',
      capture: story('<button class="ui-button ui-button--primary" data-variant="primary" data-full="">Go</button>'),
    },
    {
      prop: 'pressed',
      value: 'true',
      capture: story(
        '<button class="ui-button ui-button--primary" data-variant="primary" aria-pressed="true">Go</button>',
      ),
    },
  ],
  warnings: [],
}

describe('the part of a library story that is the component', () => {
  it('names it by the convention’s class or attribute', () => {
    expect(ownPartSelector('ArmedButton', { classPrefix: 'ui-' })).toBe('.ui-armed-button')
    expect(ownPartSelector('Stat Tile', { attribute: 'data-component' })).toBe(
      '[data-component="stat-tile" i], [data-component="stattile" i]',
    )
    expect(ownPartSelector('Button', { attribute: 'data-component' })).toBe('[data-component="button" i]')
    expect(ownPartSelector('Button', { attribute: 'data.component' })).toBeUndefined()
    expect(ownPartSelector('Button', { classPrefix: 'ui.' })).toBeUndefined()
  })
})

describe('the marker a library component is recognised by', () => {
  it('takes the prefixed classes every render wears, and the attributes its props show as', () => {
    expect(renderedMarkerOf(buttonCapture, { classPrefix: 'ui-' })).toEqual({
      classes: ['ui-button'],
      prefix: 'ui-',
      props: { 'data-variant': 'variant', 'data-full': 'full', 'aria-pressed': 'pressed' },
    })
  })

  it('takes an attribute naming the component instead', () => {
    const named: ComponentCapture = {
      ...buttonCapture,
      props: [],
      base: story('<div data-component="card" class="card">x</div>'),
      variants: [],
    }
    expect(renderedMarkerOf(named, { attribute: 'data-component' })).toEqual({
      attribute: 'data-component',
      value: 'card',
    })
  })

  it('leaves out a modifier class no control happened to vary', () => {
    const fixed: ComponentCapture = {
      ...buttonCapture,
      props: [],
      base: story('<button class="ui-button ui-button--md ui-icon-button">Go</button>'),
      variants: [],
    }
    expect(renderedMarkerOf(fixed, { classPrefix: 'ui-' })).toEqual({
      classes: ['ui-button', 'ui-icon-button'],
      prefix: 'ui-',
    })
  })

  it('says when the marker belongs to another component the story renders', () => {
    const armed = { ...buttonCapture, name: 'ArmedButton' }
    const marker = renderedMarkerOf(armed, { classPrefix: 'ui-' })!
    expect(marker.classes).toEqual(['ui-button'])
    expect(markerNamesIt(marker, 'ArmedButton')).toBe(false)
    expect(markerNamesIt(marker, 'Button')).toBe(true)
    expect(markerNamesIt({ attribute: 'data-jui', value: 'icon-button' }, 'IconButton')).toBe(true)
    expect(markerNamesIt({ classes: ['acme-ui-button'], prefix: 'acme-ui-' }, 'Button')).toBe(true)
    expect(markerNamesIt({ classes: ['acme-ui-button'], prefix: 'acme-ui-' }, 'UiButton')).toBe(false)
  })

  it('maps an enum whose unset value leaves the attribute out', () => {
    const tone: ComponentCapture = {
      ...buttonCapture,
      props: [
        { name: 'tone', arg: 'tone', kind: 'enum', options: ['(none)', 'warm', 'cool'], values: [], default: '(none)' },
      ],
      base: story('<b class="ui-badge">x</b>'),
      variants: [
        { prop: 'tone', value: 'warm', capture: story('<b class="ui-badge" data-tone="warm">x</b>') },
        { prop: 'tone', value: 'cool', capture: story('<b class="ui-badge" data-tone="cool">x</b>') },
      ],
    }
    expect(renderedMarkerOf(tone, { classPrefix: 'ui-' })?.props).toEqual({ 'data-tone': 'tone' })
    /* left out for a value that is not the default: an instance would read it back as the default */
    const off = { ...tone, props: [{ ...tone.props[0]!, default: 'warm' }] }
    const offBase = {
      ...off,
      base: story('<b class="ui-badge" data-tone="warm">x</b>'),
      variants: [
        { prop: 'tone', value: '(none)', capture: story('<b class="ui-badge">x</b>') },
        { prop: 'tone', value: 'cool', capture: story('<b class="ui-badge" data-tone="cool">x</b>') },
      ],
    }
    expect(renderedMarkerOf(offBase, { classPrefix: 'ui-' })?.props).toBeUndefined()
  })

  it('is nothing when the root carries no mark of the convention', () => {
    expect(renderedMarkerOf(buttonCapture, { classPrefix: 'x-' })).toBeUndefined()
  })
})

/* the Button as its library publishes it: the kit's template, its classes made prop rules */
const button: ComponentDef = {
  id: 'cbutton000',
  name: 'Button',
  description: '',
  template:
    '<button class="sb-root ui-button" data-variant="primary" data-full="false" data-pressed="false" data-doop-part="r0"><span data-doop-part="r1" data-doop-prop="label">Go</span></button>',
  css: '',
  rawCss: '',
  head: [],
  props: [
    { name: 'variant', type: 'enum', options: ['primary', 'ghost'], default: 'primary' },
    { name: 'full', type: 'enum', options: ['false', 'true'], default: 'false' },
    { name: 'pressed', type: 'enum', options: ['false', 'true'], default: 'false' },
    { name: 'label', type: 'text' },
  ],
  slots: [],
  rev: 3,
  mainFrameId: null,
  history: [],
  createdAt: 0,
  updatedAt: 0,
  updatedBy: 'test',
}

const card: ComponentDef = {
  ...button,
  id: 'ccard00000',
  name: 'Card',
  template: '<section class="sb-root ui-card" data-doop-part="c0"><h3 data-doop-part="c1">Title</h3></section>',
  props: [],
}

const partOf = (def: ComponentDef, marker: LibraryPart['marker']): LibraryPart => ({
  id: def.id,
  name: def.name,
  canvasId: 'library',
  template: def.template,
  props: def.props,
  marker,
})

const parts = [
  partOf(button, {
    classes: ['ui-button'],
    props: { 'data-variant': 'variant', 'data-full': 'full', 'aria-pressed': 'pressed' },
  }),
  partOf(card, { classes: ['ui-card'] }),
]

type Element = Tree.Element
const isElement = (node: Tree.Node): node is Element => 'tagName' in node

/** The markup with Doop's own attributes taken off: what the page's CSS sees. */
function asPageSees(html: string): string {
  const root = parseFragment(html).childNodes.find(isElement)!
  const strip = (el: Element) => {
    el.attrs = el.attrs.filter((attr) => !attr.name.startsWith('data-doop-'))
    for (const child of el.childNodes) if (isElement(child)) strip(child)
  }
  strip(root)
  return serializeOuter(root)
}

const expand = (html: string) => {
  const ctx = contextOfDefs(() => [button, card])
  const out = expandUses(html, ctx, [], 0, { final: true })
  return { out, issues: ctx.issues }
}

const screen = [
  '<main class="sb-root app-screen">',
  '<section class="ui-card mt-4" style="padding: 12px">',
  '<h3>Caffeine</h3>',
  '<svg class="chart"><path d="M0 0L10 10"></path></svg>',
  '<a class="ui-button ui-button--ghost w-full" data-variant="ghost" data-full="" href="/log">Log a drink</a>',
  '</section>',
  '<button class="ui-button ui-button--primary" data-variant="primary" aria-pressed="true">Save</button>',
  '</main>',
].join('')

describe('a screen’s library parts as instances', () => {
  it('writes each part as an instance with its props, and renders exactly what was captured', () => {
    const result = useLibraryParts(screen, parts)
    expect(result.flat).toEqual([])
    expect(Object.fromEntries(result.used)).toEqual({ [button.id]: 2, [card.id]: 1 })
    expect(result.html).toContain(`<doop-use component="${card.id}"`)
    expect(result.html).toContain(`component="${button.id}" full="false" pressed="true" variant="primary"`)

    const { out, issues } = expand(result.html)
    expect(issues).toEqual([])
    expect(asPageSees(out)).toBe(asPageSees(screen))
    /* the Button inside the Card's children is an instance too, with the props its attributes show */
    expect(out).toContain(
      `data-doop-props="{&quot;full&quot;:&quot;true&quot;,&quot;pressed&quot;:&quot;false&quot;,&quot;variant&quot;:&quot;ghost&quot;}"`,
    )
    /* each is an instance of its library component */
    expect(out.match(new RegExp(`data-doop-instance="${button.id}"`, 'g'))).toHaveLength(2)
    expect(out).toContain(`data-doop-instance="${card.id}"`)
  })

  it('keeps a captured part’s children once, in the DOM, and reads them back from there', () => {
    const { out } = expand(useLibraryParts(screen, parts).html)
    /* the instance's marker holds its captured root, not its children again */
    const markers = [...out.matchAll(/data-doop-overrides="([^"]*)"/g)].map((match) =>
      match[1]!.replace(/&quot;/g, '"'),
    )
    expect(markers.length).toBeGreaterThan(0)
    for (const marker of markers)
      expect(JSON.parse(marker)).not.toHaveProperty([Object.keys(JSON.parse(marker))[0]!, 'html'])
    /* written back as <doop-use> and drawn again, the screen is the same */
    const ctx = contextOfDefs(() => [button, card])
    const again = compactDocument(out, ctx)
    expect(again).toContain('<doop-use')
    expect(asPageSees(expand(again).out)).toBe(asPageSees(screen))
    /* the same with the Button's component not found: its children still go back into its overrides */
    const unknown = compactDocument(
      out,
      contextOfDefs(() => [card]),
    )
    expect(unknown).toContain('Log a drink')
    expect(unknown).toContain('&quot;html&quot;:&quot;Save&quot;')
    const saved = findMarked(out, DOOP_ATTR.instance).find((found) => found.el.tagName === 'button')!
    expect(
      reconcileInstance(
        saved.el,
        contextOfDefs(() => [card]),
      )?.overrides.parts,
    ).toMatchObject({
      r0: { captured: true, html: 'Save' },
    })
  })

  it('keeps an attribute that is no value of its prop as captured, leaving the prop at its default', () => {
    const odd = '<main class="sb-root"><button class="ui-button" data-variant="huge">Go</button></main>'
    const result = useLibraryParts(odd, parts)
    expect(result.flat).toEqual([])
    expect(result.html).not.toContain('variant="huge"><')
    expect(asPageSees(expand(result.html).out)).toBe(asPageSees(odd))
  })

  it('leaves a part flat, with why, when it cannot render as captured', () => {
    const keyless = partOf(
      { ...card, template: '<section class="ui-card"><h3>Title</h3></section>' },
      {
        classes: ['ui-card'],
      },
    )
    const odd = '<main class="sb-root"><section class="ui-card"><h3>Hi</h3></section></main>'
    const result = useLibraryParts(odd, [keyless])
    expect(result.html).toBe(odd)
    expect(result.flat).toEqual([{ name: 'Card', reason: 'its published template has no root to override' }])
  })

  it('leaves a part flat when the screen binds one of its own props inside it', () => {
    const bound = '<main class="sb-root"><button class="ui-button"><span data-doop-prop="cta">Go</span></button></main>'
    const result = useLibraryParts(bound, parts)
    expect(result.html).toBe(bound)
    expect(result.flat[0]?.reason).toContain('binds a prop')
  })

  it('never takes an attribute marker without its value', () => {
    const loose = partOf(card, { attribute: 'data-component' })
    expect(useLibraryParts('<main><div><p>x</p></div></main>', [loose]).used.size).toBe(0)
  })

  it('stamps an enum prop again on any instance not drawn as captured', () => {
    const plain =
      '<doop-use component="cbutton000" variant="ghost" overrides="{&quot;r0&quot;:{&quot;attrs&quot;:{&quot;data-variant&quot;:null}}}"></doop-use>'
    expect(expand(plain).out).toContain('data-variant="ghost"')
  })

  it('leaves an enum prop to the engine where the capture says the same', () => {
    const result = useLibraryParts(
      '<main><button class="ui-button" data-variant="ghost" data-full="false" data-pressed="false">Go</button></main>',
      parts,
    )
    expect(result.html).not.toContain('&quot;data-variant&quot;')
    expect(result.html).toContain('&quot;captured&quot;:true')
  })

  it('gives a part marked alike to the component the marker names', () => {
    const armed = partOf({ ...button, id: 'carmed0000', name: 'ArmedButton' }, { classes: ['ui-button'] })
    const result = useLibraryParts('<main><button class="ui-button">Go</button></main>', [armed, parts[0]!])
    expect([...result.used.keys()]).toEqual([button.id])
  })

  it('gives a variant wearing its base class too to the variant', () => {
    const icon = partOf(
      { ...button, id: 'cicon00000', name: 'IconButton' },
      { classes: ['ui-button', 'ui-icon-button'], prefix: 'ui-' },
    )
    const result = useLibraryParts('<main><button class="ui-button ui-icon-button">Go</button></main>', [
      parts[0]!,
      icon,
    ])
    expect([...result.used.keys()]).toEqual([icon.id])
  })

  it('says when two library components are marked alike', () => {
    const one = partOf({ ...button, id: 'cone000000', name: 'One' }, { classes: ['ui-btn'] })
    const two = partOf({ ...button, id: 'ctwo000000', name: 'Two' }, { classes: ['ui-btn'] })
    const result = useLibraryParts('<main><button class="ui-btn">Go</button></main>', [one, two])
    expect(result.used.size).toBe(0)
    expect(result.flat[0]?.name).toBe('One / Two')
  })

  it('never makes the screen’s own root an instance', () => {
    const own = '<section class="sb-root ui-card"><h3>Only</h3></section>'
    expect(useLibraryParts(own, parts).html).toBe(own)
  })
})
