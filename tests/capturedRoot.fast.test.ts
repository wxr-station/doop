import { describe, expect, it } from 'vitest'
import { parseFragment, serializeOuter, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { contextOfDefs, escapeAttr, expandUses, prepareInstances, templateFromMain } from '../shared/componentEngine.ts'
import {
  markRenderRev,
  type ComponentDef,
  type ComponentProp,
  type LibraryComponent,
  type PartOverride,
} from '../shared/components.ts'
import { restingHtml } from '../shared/frameRest.ts'
import { wakingHtml } from '../shared/frameWake.ts'
import { linkedDef, pullLinked } from '../shared/libraryCommands.ts'
import { useLibraryParts, type LibraryPart } from '../shared/libraryParts.ts'

/*
 * An instance drawn as captured, while its library component takes one publication after another:
 * it keeps the root and the content the app drew. Ordinary instances follow the component.
 */

const enumProp = (name: string, options: string[]): ComponentProp => ({
  name,
  type: 'enum',
  options,
  default: options[0]!,
})

const publication = (rev: number, template: string, props: ComponentProp[] = []): LibraryComponent => ({
  canvasId: 'library',
  id: 'cchip00000',
  name: 'Chip',
  description: '',
  template,
  css: '',
  rawCss: '',
  head: [],
  props,
  slots: [],
  code: {
    rendered: { classes: ['ui-chip'], props: { 'data-tone': 'tone', disabled: 'disabled' } },
  } as LibraryComponent['code'],
  rev,
  publishedAt: 0,
  publishedBy: 'Tester',
})

const FIRST = publication(
  1,
  '<button class="sb-root ui-chip" type="button" data-doop-part="old"><span data-doop-part="olda">Sample</span></button>',
  [enumProp('tone', ['quiet', 'loud']), { name: 'disabled', type: 'boolean', default: 'false' }],
)

/** What a later publication may do to the root. */
const NEXT: [string, LibraryComponent][] = [
  [
    'another tag and key',
    publication(2, '<a class="ui-chip v2" href="#" data-doop-part="new"><i data-doop-part="newa">New sample</i></a>', [
      enumProp('tone', ['loud', 'quiet']),
      enumProp('size', ['s', 'm']),
    ]),
  ],
  [
    'the same tag and key, other attributes and children',
    publication(2, '<button class="ui-chip v2" role="switch" data-doop-part="old"><i>New sample</i>!</button>', [
      enumProp('size', ['s', 'm']),
    ]),
  ],
  [
    'the same tag under another key',
    publication(2, '<button class="ui-chip v2" data-doop-part="new">New sample</button>', []),
  ],
  [
    'a root that is a slot',
    publication(2, '<div class="ui-chip v2" data-doop-slot="content" data-doop-part="new">New sample</div>'),
  ],
]

/** The definition after a canvas pulls `next`, by the real pull. */
function pulled(def: ComponentDef, next: LibraryComponent): ComponentDef {
  let held = def
  const store = {
    by: 'Tester',
    now: () => 1,
    components: () => [held],
    unit: <T>(work: () => T) => work(),
    saveComponent: (saved: ComponentDef) => {
      markRenderRev(saved, held)
      held = saved
    },
    announceAdopted: () => {},
    carryLibraryTokens: () => {},
    usage: () => ({ instances: 0, frames: [] }),
    queuePropagation: () => {},
    log: () => {},
  } as unknown as Parameters<typeof pullLinked>[0]
  pullLinked(store, def, [next], () => undefined)
  return held
}

const first = linkedDef(FIRST, 'Chip', 'Tester', 0)
const part: LibraryPart = {
  id: first.id,
  name: first.name,
  canvasId: 'library',
  template: first.template,
  props: first.props,
  marker: FIRST.code!.rendered!,
}

const SCREEN = [
  '<main class="screen">',
  '<button class="ui-chip big" type="button" data-tone="quiet" title="Out" disabled=""><b>Outer</b>',
  '<button-row><a class="ui-chip" data-tone="loud" disabled="" href="/in">Inner</a></button-row></button>',
  '</main>',
].join('')

const withIds = (html: string) =>
  html.replaceAll('<doop-use component="cchip00000"', () => `<doop-use component="cchip00000" id="${nextId()}"`)
let ids = 0
const nextId = () => `chip${String(++ids).padStart(2, '0')}`

/** The screen as an import writes it now. */
const captured = useLibraryParts(SCREEN, [part]).html

/** The same as the version before `follows` left it: no attribute or tag the template also had, and a
 *  null for one only the template had. */
const older = captured.replace(/overrides="([^"]*)"/g, (_, raw: string) => `overrides="${leaner(raw)}"`)

function leaner(raw: string): string {
  const parts = JSON.parse(
    raw.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'),
  ) as Record<string, PartOverride>
  for (const root of Object.values(parts)) {
    delete root.follows
    delete root.props
    if (root.tag === 'button') delete root.tag
    if (root.attrs?.type === 'button') delete root.attrs.type
    else root.attrs = { ...root.attrs, type: null }
    root.html = root.html?.replace(/overrides="([^"]*)"/g, (_, inner: string) => `overrides="${leaner(inner)}"`)
  }
  return escapeAttr(JSON.stringify(parts))
}

type Element = Tree.Element
/** The markup as the page sees it: Doop's own attributes off, the rest in one order. */
function seen(html: string): string {
  const strip = (el: Element) => {
    el.attrs = el.attrs.filter((attr) => !attr.name.startsWith('data-doop-'))
    el.attrs.sort((a, b) => a.name.localeCompare(b.name))
    for (const child of el.childNodes) if ('tagName' in child) strip(child)
  }
  const root = parseFragment(html).childNodes[0] as Element
  strip(root)
  return serializeOuter(root)
}

const expand = (html: string, defs: ComponentDef[]) =>
  expandUses(
    html,
    contextOfDefs(() => defs),
    [],
    0,
    { final: true },
  )
const upgrade = (html: string, defs: ComponentDef[]) =>
  prepareInstances(
    html,
    contextOfDefs(() => defs),
  )

/** A component of the canvas's own holding the captured parts: its template, as its main is saved. */
function screenOf(source: string, chip = first): ComponentDef {
  const root = parseFragment(
    expand(withIds(source), [chip])
      .replace('<main', '<main data-doop-part="m0"')
      .replace(/(<main[^>]*><button[^>]*) data-doop-instance/, '$1 data-doop-part="m1" data-doop-instance'),
  ).childNodes[0] as Element
  const template = templateFromMain(
    root,
    contextOfDefs(() => [chip]),
  )
  return { ...first, id: 'cscreen000', name: 'Screen', template, props: [], source: undefined }
}

describe.each([
  ['now', captured],
  ['by an earlier version', older],
])('instances captured %s', (when, source) => {
  it('render what the app drew', () => {
    expect(source.includes('follows')).toBe(when === 'now')
    expect(source.includes('&quot;type&quot;')).toBe(when === 'now')
    expect(seen(expand(source, [first]))).toBe(seen(SCREEN))
  })

  it.each(NEXT)('keep their root and content through %s', (_, next) => {
    const second = pulled(first, next)
    const third = pulled(second, { ...FIRST, rev: 3, template: FIRST.template.replace('Sample', 'Third') })
    const fourth = pulled(third, { ...next, rev: 4 })

    /* written out, brought up to each publication in turn */
    let drawn = expand(withIds(source), [first])
    for (const def of [second, third, fourth]) {
      drawn = upgrade(drawn, [def])
      expect(drawn).toContain(`data-doop-rev="${def.rev}"`)
      expect(seen(drawn)).toBe(seen(SCREEN))
    }

    /* at rest as references, read at each */
    const resting = restingHtml(expand(withIds(source), [first]), [first])
    expect(resting).toContain('<doop-use')
    for (const def of [second, third, fourth]) {
      const awake = wakingHtml(resting, [def], 'frame')
      expect(seen(awake)).toBe(seen(SCREEN))
      expect(seen(wakingHtml(restingHtml(awake, [def]), [def], 'frame'))).toBe(seen(SCREEN))
    }
  })

  it.each(NEXT)('leave a frame placing their screen without overrides through %s', (_, next) => {
    const screen = screenOf(source)
    expect(screen.template).toContain('data-doop-part="m1"')
    const placed = expand('<doop-use component="cscreen000" id="placed"></doop-use>', [first, screen])
    expect(seen(placed)).toBe(seen(SCREEN))
    const second = pulled(first, next)
    const drawn = upgrade(placed, [second, screen])
    expect(seen(drawn)).toBe(seen(SCREEN))
    expect(restingHtml(drawn, [second, screen])).toBe('<doop-use component="cscreen000" id="placed"></doop-use>')
  })
})

describe('captures that went through a pull of the version before, which kept no roots', () => {
  /** The component as that version's pull left it. */
  const before = (def: ComponentDef): ComponentDef => {
    const { capturedOver: _roots, ...source } = def.source!
    return { ...def, source }
  }
  const MOVED = publication(
    2,
    '<section class="ui-chip v2" lang="en" data-doop-part="new"><i data-doop-part="newa">New sample</i></section>',
    [enumProp('tone', ['quiet', 'loud']), enumProp('size', ['s', 'm'])],
  )
  const second = before(pulled(first, MOVED))
  const third = pulled(second, { ...MOVED, rev: 3, template: MOVED.template.replace('v2', 'v3') })
  const fourth = pulled(third, { ...NEXT[1]![1], rev: 4 })

  it('have their root back at the next pull, with nothing taken for an edit', () => {
    let drawn = expand(withIds(older), [second])
    expect(drawn).toContain('Outer')
    for (const def of [third, fourth]) {
      drawn = upgrade(drawn, [def])
      expect(seen(drawn)).toBe(seen(SCREEN))
    }
  })

  it('pin nothing on a frame placing their screen', () => {
    const screen = screenOf(older)
    let drawn = expand('<doop-use component="cscreen000" id="placed"></doop-use>', [second, screen])
    for (const def of [third, fourth]) {
      drawn = upgrade(drawn, [def, screen])
      expect(seen(drawn)).toBe(seen(SCREEN))
      expect(restingHtml(drawn, [def, screen])).toBe('<doop-use component="cscreen000" id="placed"></doop-use>')
    }
  })

  it('have their root back where that version drew the sample over them', () => {
    const marker = escapeAttr(
      JSON.stringify({ old: { captured: true, attrs: { class: 'ui-chip mine', title: 'Out' } } }),
    )
    const damaged = `<section class="ui-chip v2" lang="en" data-tone="quiet" data-size="s" data-doop-instance="cchip00000" data-doop-rev="2" data-doop-id="chip77" data-doop-props="{&quot;tone&quot;:&quot;quiet&quot;}" data-doop-overrides="${marker}"><i data-doop-part="newa">New sample</i></section>`
    expect(seen(upgrade(damaged, [third]))).toBe(
      '<button class="ui-chip mine" data-tone="quiet" title="Out" type="button"><i>New sample</i></button>',
    )
  })

  it.each([
    [
      'a style',
      '{"style":{"color":"red"}}',
      'class="ui-chip v2" style="color: red"',
      'class="ui-chip mine"',
      'style="color: red" ',
    ],
    ['a class', '{"attrs":{"class":"ui-chip v2 mt-4"}}', 'class="ui-chip v2 mt-4"', 'class="ui-chip mine mt-4"', ''],
  ])('take only the edit of %s somebody made on that sample', (_, own, drawnAs, css, style) => {
    const marker = escapeAttr(`{"new":${own},"old":{"captured":true,"attrs":{"class":"ui-chip mine","title":"Out"}}}`)
    const element = (attrs: string) =>
      `<section ${attrs} lang="en" data-tone="quiet" data-size="s" data-doop-instance="cchip00000" data-doop-rev="2" data-doop-id="chip77" data-doop-props="{&quot;tone&quot;:&quot;quiet&quot;}" data-doop-overrides="${marker}">Sample</section>`
    const kept = `<button ${css} data-tone="quiet" ${style}title="Out" type="button">Sample</button>`
    for (const defs of [[third], [third, fourth]]) {
      let drawn = element(drawnAs)
      for (const def of defs) drawn = upgrade(drawn, [def])
      expect(seen(drawn)).toBe(kept)
    }
    /* made in this very write, on the plain sample */
    const plain = marker.replace(escapeAttr(`"new":${own},`), '')
    expect(seen(upgrade(element(drawnAs).replace(marker, plain), [third]))).toBe(kept)
  })

  it('stand on the roots kept when the component says no more how it renders', () => {
    const plain = (def: ComponentDef): ComponentDef => ({ ...def, code: undefined })
    const next = pulled(plain(first), { ...NEXT[0]![1], code: undefined })
    expect(seen(expand(withIds(older), [next]))).toBe(seen(SCREEN))
  })

  it('leave a publication of the rules alone where it was', () => {
    const restyled = pulled(first, { ...FIRST, rev: 2, css: '.ui-chip { color: red }' })
    expect(restyled.renderRev).toBe(1)
    expect(restyled.source).not.toHaveProperty('capturedOver')
  })
})

describe('a captured instance somebody edits', () => {
  const second = pulled(first, NEXT[0]![1])
  const one = '<main><button class="ui-chip" type="button" data-tone="quiet">Mine</button></main>'
  const drawn = () => upgrade(expand(withIds(useLibraryParts(one, [part]).html), [first]), [second])

  it('keeps an edit to its root and its content through the next publication', () => {
    const edited = drawn().replace('type="button"', 'type="submit" lang="en"').replace('>Mine<', '>Yours<')
    const out = upgrade(upgrade(edited, [second]), [pulled(second, { ...FIRST, rev: 3 })])
    expect(seen(out)).toBe(seen(one.replace('type="button"', 'type="submit" lang="en"').replace('>Mine<', '>Yours<')))
  })

  it('has one place for its root, whichever key an override of it names', () => {
    const use = (more: PartOverride) => {
      const parts = { old: { captured: true, follows: ['tone'], tag: 'button', attrs: { title: 'Out' }, html: 'Mine' } }
      const overrides = escapeAttr(JSON.stringify({ ...parts, new: more }))
      return expand(`<doop-use component="cchip00000" id="chip55" tone="loud" overrides="${overrides}"></doop-use>`, [
        second,
      ])
    }
    const titled = use({ attrs: { title: 'A' }, style: { color: 'red' } })
    expect(titled).toContain('title="A"')
    const again = upgrade(titled.replace('title="A"', 'title="B"').replace('color: red', 'color: blue'), [second])
    expect(again).toContain('title="B"')
    expect(again).toContain('color: blue')
    /* and it stays through a publication with another key */
    expect(seen(upgrade(again, [pulled(second, { ...FIRST, rev: 3 })]))).toBe(seen(again))
    expect(seen(use({ html: '<b>Set</b>' }))).toContain('<b>Set</b>')
    expect(seen(use({ text: 'a < b' }))).toContain('a &lt; b')
  })

  it('draws the same once its component is read back from a store that sorts keys', () => {
    /* two pulls by the version that kept no roots, with an edit under each root's key */
    const drop = (def: ComponentDef): ComponentDef => {
      const { capturedOver: _roots, ...source } = def.source!
      return { ...def, source }
    }
    const rooted = (rev: number, key: string) =>
      publication(rev, `<a class="ui-chip" data-doop-part="${key}">New sample</a>`)
    const older = drop(pulled(first, rooted(2, 'zb')))
    const recent = drop(pulled(older, rooted(3, 'aa')))
    const last = pulled(recent, rooted(4, 'c'))
    /* jsonb keeps an object's keys by length, then by bytes */
    const sorted = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(sorted)
      if (!value || typeof value !== 'object') return value
      const entries = Object.entries(value).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1))
      return Object.fromEntries(entries.map(([key, inner]) => [key, sorted(inner)]))
    }
    const parts = {
      old: { captured: true, html: 'Mine' },
      zb: { style: { color: 'red' } },
      aa: { style: { color: 'blue' } },
    }
    const use = `<doop-use component="cchip00000" id="chip56" overrides="${escapeAttr(JSON.stringify(parts))}"></doop-use>`
    expect(expand(use, [last])).toContain('color: blue')
    expect(expand(use, [{ ...last, source: sorted(last.source) as ComponentDef['source'] }])).toBe(expand(use, [last]))
  })

  it.each(['before', 'after'])('has a class added %s its overrides, and keeps its own', (where) => {
    for (const key of ['old', 'new']) {
      const overrides = `overrides="${escapeAttr(JSON.stringify({ [key]: { captured: true, follows: [], props: [], tag: 'button', attrs: { class: 'ui-chip big' }, html: 'Mine' } }))}"`
      const written = where === 'before' ? `class="mt-4" ${overrides}` : `${overrides} class="mt-4"`
      const out = expand(`<doop-use component="cchip00000" ${written}></doop-use>`, [second])
      expect(seen(out)).toBe('<button class="ui-chip big mt-4">Mine</button>')
    }
  })

  it('takes nothing from a root the library bound to a prop', () => {
    const bound = pulled(
      second,
      publication(
        3,
        '<button class="ui-chip" data-doop-prop="disabled:disabled,style.color:tone" data-doop-part="third">Sample</button>',
        first.props,
      ),
    )
    const plain = '<main><button class="ui-chip" data-tone="quiet">Mine</button></main>'
    const made = useLibraryParts(plain, [part]).html
    expect(made).toContain('disabled="false"')
    for (const use of [made, made.replace(/overrides="([^"]*)"/, (_, raw: string) => `overrides="${leaner(raw)}"`)])
      expect(seen(upgrade(expand(withIds(use), [first]), [bound]))).toBe(plain)
  })

  it('reports an attribute it has no use for, and keeps the props of the capture quietly', () => {
    const issues = (more: string) => {
      const ctx = contextOfDefs(() => [pulled(second, publication(3, FIRST.template))])
      const use = useLibraryParts(one, [part]).html.replace('<doop-use', () => `<doop-use ${more}`)
      expandUses(use, ctx, [], 0, { final: true })
      return ctx.issues.map((issue) => issue.code)
    }
    expect(issues('')).toEqual([])
    expect(issues('title="Save"')).toEqual(['unknown_prop'])
    expect(issues('tnoe="loud"')).toEqual(['unknown_prop'])
    const ctx = contextOfDefs(() => [second])
    const sized = useLibraryParts(one, [part]).html.replace('<doop-use', '<doop-use size="xl"')
    expandUses(sized, ctx, [], 0, { final: true })
    expect(ctx.issues.map((issue) => issue.code)).toEqual(['invalid_prop_value'])
  })

  it('keeps an attribute named like a prop the component gained since', () => {
    const sized = upgrade(drawn().replace('type="button"', 'type="button" data-size="m"'), [second])
    expect(sized).toContain('data-size="m"')
    expect(upgrade(sized, [pulled(second, { ...FIRST, rev: 3 })])).toContain('data-size="m"')
  })

  it('follows its tone where the root is edited', () => {
    const louder = upgrade(drawn().replace('data-tone="quiet"', 'data-tone="loud"'), [second])
    expect(louder).toContain(
      'data-doop-props="{&quot;disabled&quot;:&quot;false&quot;,&quot;tone&quot;:&quot;loud&quot;}"',
    )
    expect(louder).toContain('data-tone="loud"')
  })

  it.each([1, 'tone', [1], {}])('is drawn when its follows is no list of names: %j', (follows) => {
    const overrides = escapeAttr(JSON.stringify({ old: { captured: true, follows, html: 'Mine' } }))
    expect(expand(`<doop-use component="cchip00000" overrides="${overrides}"></doop-use>`, [first])).toContain('Mine')
  })

  it('still shows its tone prop on the root', () => {
    const louder = useLibraryParts(one, [part]).html.replace('tone="quiet"', 'tone="loud"')
    expect(expand(louder, [first])).toContain('data-tone="loud"')
  })
})

describe('a captured instance and a frame placing its screen, through many publications', () => {
  const props: ComponentProp[] = [
    enumProp('tone', ['quiet', 'loud']),
    { name: 'disabled', type: 'boolean', default: 'false' },
    { name: 'aria-pressed', type: 'boolean', default: 'false' },
    { name: 'data-full', type: 'boolean', default: 'false' },
  ]
  const start = publication(1, FIRST.template, props)
  const rendered = {
    classes: ['ui-chip'],
    props: { 'data-tone': 'tone', disabled: 'disabled', 'aria-pressed': 'aria-pressed', 'data-full': 'data-full' },
  }
  const later = [
    publication(2, '<a class="ui-chip v2" href="#" lang="en" data-doop-part="k2">Two</a>', props.slice(0, 1)),
    publication(
      3,
      '<section class="v3" role="group" data-doop-prop="title:label,hidden:disabled,style.color:tone" data-doop-part="k3"><b>Three</b></section>',
      [enumProp('tone', ['loud', 'new']), { name: 'label', type: 'text' }, { name: 'disabled', type: 'boolean' }],
    ),
    publication(4, '<div data-doop-slot="content" class="v4" style="color: red" data-doop-part="k4">Four</div>', [
      enumProp('size', ['s', 'm']),
    ]),
    publication(5, '<button class="v5" type="submit" data-doop-part="old">Five</button>', props.slice(1)),
  ]
  const DRAWN = [
    '<main class="screen"><button aria-pressed="true" class="ui-chip big" type="button" data-full="" data-tone="loud" title="Out"><b>Outer</b>',
    '<button-row><a class="ui-chip" aria-pressed="true" data-full="" data-tone="quiet" disabled="" href="/in">Inner</a></button-row></button></main>',
  ].join('')
  const made = useLibraryParts(DRAWN, [{ ...part, template: start.template, props, marker: rendered }]).html

  it.each([
    ['now', made],
    ['by an earlier version', made.replace(/overrides="([^"]*)"/g, (_, raw: string) => `overrides="${leaner(raw)}"`)],
  ])('made %s, change by the one edit alone', (_, source) => {
    let def = linkedDef(start, 'Chip', 'Tester', 0)
    const screen = screenOf(source, def)
    const placement = '<doop-use component="cscreen000" id="placed"></doop-use>'
    let drawn = expand(withIds(source), [def])
    let placed = expand(placement, [def, screen])
    let want = DRAWN
    for (const [at, next] of later.entries()) {
      def = pulled(def, next)
      drawn = upgrade(drawn, [def])
      placed = upgrade(placed, [def, screen])
      expect(seen(drawn)).toBe(seen(want))
      expect(seen(placed)).toBe(seen(DRAWN))
      expect(restingHtml(placed, [def, screen])).toBe(placement)
      expect(seen(wakingHtml(restingHtml(drawn, [def]), [def], 'frame'))).toBe(seen(want))
      expect(seen(wakingHtml(placement, [def, screen], 'frame'))).toBe(seen(DRAWN))
      if (at !== 1) continue
      const edit = (html: string) =>
        html
          .replace('title="Out"', 'title="Edited"')
          .replace('ui-chip big', 'ui-chip big mt-4')
          .replace('Outer', 'Ours')
      drawn = upgrade(edit(drawn), [def])
      want = edit(DRAWN)
      expect(seen(drawn)).toBe(seen(want))
    }
  })
})

describe('a captured table row placed by a frame', () => {
  const library = (id: string, tag: string) => ({
    ...first,
    id,
    name: id,
    template: `<${tag} class="ui-${id}" data-doop-part="old">Sample</${tag}>`,
    props: [],
  })
  const [table, row, cell] = [library('ctable0000', 'table'), library('crow000000', 'tr'), library('ccell00000', 'td')]
  const use = (def: ComponentDef, tag: string | undefined, html: string) => {
    const record = tag
      ? { captured: true, follows: [], props: [], tag, attrs: { class: 'mine' }, html }
      : { captured: true, html }
    return `<doop-use component="${def.id}" id="${def.id.slice(0, 6)}" overrides="${escapeAttr(JSON.stringify({ old: record }))}"></doop-use>`
  }

  it.each([
    ['made now', 'table', 'tr', 'td'],
    ['by an earlier version', undefined, undefined, undefined],
  ])('%s keeps an edit to a plain cell, and has no override without one', (_, outer, tr, td) => {
    const cells = `${use(cell, td, 'A')}<td class="note">B</td>`
    const rows = `<tbody>${use(row, tr, cells)}</tbody>`
    const screen = {
      ...first,
      id: 'cscreen000',
      name: 'Screen',
      template: `<main data-doop-part="m0">${use(table, outer, rows).replace(/<doop-use component="(\w+)" id="\w+"/, '<doop-use component="$1" data-doop-part="m1"')}</main>`,
      props: [],
      source: undefined,
    }
    const defs = [table, row, cell, screen]
    const placement = '<doop-use component="cscreen000" id="placed"></doop-use>'
    const placed = expand(placement, defs)
    expect(placed).toContain('<td class="note">B</td>')
    expect(restingHtml(upgrade(placed, defs), defs)).toBe(placement)

    const edited = upgrade(placed.replace('class="note"', 'class="note" style="color: red"'), defs)
    expect(edited).toContain('<td class="note" style="color: red">B</td>')
    expect(wakingHtml(restingHtml(edited, defs), defs, 'frame')).toContain('style="color: red"')
  })
})

describe('a captured root with an empty prop value', () => {
  const tones = publication(1, FIRST.template, [enumProp('tone', ['', 'loud'])])
  const chip = linkedDef(tones, 'Chip', 'Tester', 0)
  const drawnAs = (tone: string) =>
    `<main><button class="ui-chip" data-tone="${tone}" type="button">Mine</button></main>`
  const source = (tone: string) =>
    useLibraryParts(drawnAs(tone), [{ ...part, template: tones.template, props: tones.props }]).html

  it.each([
    ['made now', (html: string) => html],
    [
      'by an earlier version',
      (html: string) => html.replace(/overrides="([^"]*)"/, (_, raw: string) => `overrides="${leaner(raw)}"`),
    ],
  ])('%s shows it, as captured and as edited', (_, made) => {
    const drawn = expand(withIds(made(source(''))), [chip])
    expect(seen(drawn)).toBe(seen(drawnAs('')))
    const loud = expand(withIds(made(source('loud'))), [chip])
    expect(seen(upgrade(loud.replace('data-tone="loud"', 'data-tone=""'), [chip]))).toBe(seen(drawnAs('')))
  })

  it('by an earlier version has none for a prop with no value and no default', () => {
    const bare = { ...chip, props: [{ name: 'tone', type: 'enum', options: ['', 'loud'] } as ComponentProp] }
    const overrides = escapeAttr(JSON.stringify({ old: { captured: true, html: 'Mine' } }))
    expect(expand(`<doop-use component="cchip00000" overrides="${overrides}"></doop-use>`, [bare])).not.toContain(
      'data-tone',
    )
  })
})

describe('an ordinary instance', () => {
  const use = (parts: object) =>
    `<doop-use component="cchip00000" id="chip99" overrides="${JSON.stringify(parts).replaceAll('"', '&quot;')}"></doop-use>`

  it('follows the component, and has its overrides back when their part comes back', () => {
    const parts = { old: { attrs: { title: 'Mine' } }, olda: { text: 'My label' } }
    const placed = expand(use(parts), [first])
    expect(placed).toContain('title="Mine"')
    expect(placed).toContain('My label')

    /* the part they name is gone: kept on the instance, shown nowhere */
    const second = pulled(first, NEXT[0]![1])
    const moved = upgrade(placed, [second])
    expect(seen(moved)).toBe('<a class="ui-chip v2" data-size="s" data-tone="loud" href="#"><i>New sample</i></a>')
    expect(restingHtml(moved, [second])).toContain('My label')

    const back = upgrade(moved, [pulled(second, { ...FIRST, rev: 3 })])
    expect(back).toContain('title="Mine"')
    expect(back).toContain('My label')
  })
})
