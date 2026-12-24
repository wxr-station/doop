import { describe, expect, it } from 'vitest'
import { parseFragment, serializeOuter, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { contextOfDefs, escapeAttr, expandUses, prepareInstances, templateFromMain } from '../shared/componentEngine.ts'
import type { ComponentDef, ComponentProp, LibraryComponent, PartOverride } from '../shared/components.ts'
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
  code: { rendered: { classes: ['ui-chip'], props: { 'data-tone': 'tone' } } } as LibraryComponent['code'],
  rev,
  publishedAt: 0,
  publishedBy: 'Tester',
})

const FIRST = publication(
  1,
  '<button class="sb-root ui-chip" type="button" data-doop-part="old"><span data-doop-part="olda">Sample</span></button>',
  [enumProp('tone', ['quiet', 'loud'])],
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
    saveComponent: (saved: ComponentDef) => void (held = saved),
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
  '<button class="ui-chip big" type="button" data-tone="quiet" title="Out"><b>Outer</b>',
  '<button-row><a class="ui-chip" data-tone="loud" href="/in">Inner</a></button-row></button>',
  '</main>',
].join('')

const withIds = (html: string) =>
  html.replaceAll('<doop-use component="cchip00000"', () => `<doop-use component="cchip00000" id="${nextId()}"`)
let ids = 0
const nextId = () => `chip${String(++ids).padStart(2, '0')}`

/** The screen as an import writes it now. */
const captured = useLibraryParts(SCREEN, [part]).html

/** The same as the version before `follows` left it: no attribute or tag the template also had. */
const older = captured.replace(/overrides="([^"]*)"/g, (_, raw: string) => `overrides="${leaner(raw)}"`)

function leaner(raw: string): string {
  const parts = JSON.parse(
    raw.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'),
  ) as Record<string, PartOverride>
  for (const root of Object.values(parts)) {
    delete root.follows
    if (root.tag === 'button') delete root.tag
    if (root.attrs?.type === 'button') delete root.attrs.type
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
    const root = parseFragment(
      expand(withIds(source), [first])
        .replace('<main', '<main data-doop-part="m0"')
        .replace(/(<main[^>]*><button[^>]*) data-doop-instance/, '$1 data-doop-part="m1" data-doop-instance'),
    ).childNodes[0] as Element
    const screen: ComponentDef = {
      ...first,
      id: 'cscreen000',
      name: 'Screen',
      template: templateFromMain(
        root,
        contextOfDefs(() => [first]),
      ),
      props: [],
      source: undefined,
    }
    expect(screen.template).toContain('data-doop-part="m1"')
    const placed = expand('<doop-use component="cscreen000" id="placed"></doop-use>', [first, screen])
    expect(seen(placed)).toBe(seen(SCREEN))
    const second = pulled(first, next)
    const drawn = upgrade(placed, [second, screen])
    expect(seen(drawn)).toBe(seen(SCREEN))
    expect(restingHtml(drawn, [second, screen])).toBe('<doop-use component="cscreen000" id="placed"></doop-use>')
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

  it('still shows its tone prop on the root', () => {
    const louder = useLibraryParts(one, [part]).html.replace('tone="quiet"', 'tone="loud"')
    expect(expand(louder, [first])).toContain('data-tone="loud"')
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
