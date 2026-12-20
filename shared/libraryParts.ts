import { parseFragment, serialize, serializeOuter, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { USE_TAG, type ComponentProp, type PartOverride, type RenderedMarker } from './components.ts'
import { escapeAttr } from './componentEngine.ts'
import { DOOP_ATTR, DOOP_ATTR_PREFIX } from './doopAttrs.ts'
import type { ComponentCapture } from './storybookAcquire.ts'

/**
 * Library parts in rendered HTML. A component library declares how its components show up in an
 * app's pages (`ComponentCode.rendered`: a class or attribute on each component's root, and which
 * root attributes carry which props), and a Storybook import of the app's screens writes every
 * part it recognises as an instance of the library component instead of flat markup. Pure: no
 * store. Spec: .context/specs/storybook-import.md, "Library parts".
 *
 * An instance renders the library's template, which is never the markup the app drew: Doop's kit
 * rewrote the library's classes into prop rules, and the app may add classes, styles and children
 * of its own (a chart drawn from data). So the instance keeps what was captured as its overrides:
 * the root's tag and attributes, and its children whole. It renders the captured element exactly,
 * so the screen stays pixel-identical, while it is still an instance of the library component:
 * its props are set, "Go to main component" opens the library, and comments know where it comes
 * from. It is a capture, though: its look is the overrides, so changing a prop in Doop, or a newer
 * publication of the library, does not restyle it (resetting its overrides gives the library's
 * own rendering); the app's next push brings what the app draws then. A part that cannot be
 * written that way stays flat and is listed with the reason.
 */

type Element = Tree.Element
const isElement = (node: Tree.Node): node is Element => 'tagName' in node
const attrOf = (el: Element, name: string) => el.attrs.find((a) => a.name === name)?.value
const classesOf = (el: Element) => (attrOf(el, 'class') ?? '').split(/\s+/).filter(Boolean)

function rootOf(html: string): Element | undefined {
  return parseFragment(html).childNodes.find(isElement)
}

/* ------------------------------------------------------------------ */
/* The library's side: each component's marker, from its captures     */

/** How a library's components mark their roots, as its import is told. */
export interface RenderedConvention {
  /** each root wears a class starting with this: `ui-` for `ui-button` */
  classPrefix?: string
  /** each root carries this attribute, its value naming the component */
  attribute?: string
}

const NOT_PROPS = new Set(['class', 'style', 'id'])
const MODIFIER = /--|__/

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')

/** Whether a marker class or value is the component's own name: `dz-armed-button` or
 *  `armed-button` for ArmedButton. Without the library's prefix, one leading segment (`ui-`)
 *  is taken as it. */
function namesIt(token: string, name: string, prefix?: string): boolean {
  const own = squash(name)
  if (!own) return false
  if (prefix !== undefined) return token.startsWith(prefix) && squash(token.slice(prefix.length)) === own
  return squash(token) === own || squash(token.replace(/^[^-_]*[-_]/, '')) === own
}

const IDENT = /^-?[A-Za-z_][\w-]*$/
const kebab = (name: string) =>
  name
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase()

/** The element a story draws that the convention marks as this component (`.ui-armed-button`,
 *  `[data-component="armed-button" i]`), for a capture to take in place of a story root that
 *  is a wrapper or holds more (a trigger beside a dialog). Undefined when no plain selector says it. */
export function ownPartSelector(name: string, convention: RenderedConvention): string | undefined {
  const own = kebab(name)
  if (!own) return undefined
  const selectors: string[] = []
  const cls = `${convention.classPrefix ?? ''}${own}`
  if (convention.classPrefix && IDENT.test(cls)) selectors.push(`.${cls}`)
  if (convention.attribute && IDENT.test(convention.attribute)) {
    /* `i`: `button` is `Button` too, so only a spelling without the dashes adds one */
    for (const value of new Set([own, squash(name)]))
      if (/^[\w-]+$/.test(value)) selectors.push(`[${convention.attribute}="${value}" i]`)
  }
  return selectors.length ? selectors.join(', ') : undefined
}

/** Whether a marker names the component it belongs to, rather than one it renders or wraps. */
export function markerNamesIt(marker: RenderedMarker, name: string): boolean {
  if (marker.value !== undefined && namesIt(marker.value, name, '')) return true
  return !!marker.classes?.some((cls) => namesIt(cls, name, marker.prefix))
}

/** A prop's value as a root attribute shows it: equal, or present (not "false") for a boolean. */
function shows(prop: BooleanLike, value: string, attribute: string | undefined): boolean {
  if (attribute === value) return true
  if (!isBooleanProp(prop)) return false
  return value === 'true'
    ? attribute !== undefined && attribute !== 'false'
    : attribute === undefined || attribute === 'false'
}

type BooleanLike = { type?: string; options?: readonly string[] }

/** A Doop boolean, or an enum of `false` and `true` (how a Storybook boolean control comes in). */
const isBooleanProp = (prop: BooleanLike) =>
  prop.type === 'boolean' ||
  (prop.options?.length === 2 && prop.options.includes('true') && prop.options.includes('false'))

/** The root attribute whose value follows a prop across the renders of its values. */
function attributeOf(
  prop: ComponentCapture['props'][number],
  renders: { root: Element; value: string }[],
  skip: string | undefined,
): string | undefined {
  const own = `data-${prop.name}`
  const values = new Set(renders.map((render) => render.value))
  const names = [...new Set(renders.flatMap((render) => render.root.attrs.map((a) => a.name)))].filter(
    (name) => !NOT_PROPS.has(name) && name !== skip && !name.startsWith(DOOP_ATTR_PREFIX),
  )
  /* with one value rendered, only the convention's own name says anything */
  const candidates = values.size > 1 ? names : names.filter((name) => name === own)
  const rank = (name: string) => (name === own ? 0 : name.startsWith('aria-') ? 1 : 2)
  candidates.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
  const showsAll = (name: string) => renders.every((render) => shows(prop, render.value, attrOf(render.root, name)))
  /* an enum may leave the attribute out for one value (a control's "(none)", the default look): the
     others must show theirs */
  /* only the default may: an instance reading no attribute is left at its default */
  const showsBut = (name: string) => {
    const absent = renders.filter((render) => attrOf(render.root, name) === undefined)
    const present = renders.filter((render) => attrOf(render.root, name) !== undefined)
    return (
      absent.length > 0 &&
      absent.every((render) => render.value === prop.default) &&
      present.length > 0 &&
      present.every((render) => render.value !== prop.default && attrOf(render.root, name) === render.value)
    )
  }
  return (
    candidates.find(showsAll) ??
    (isBooleanProp(prop) || values.size < 2 ? undefined : candidates.find((name) => name === own && showsBut(name)))
  )
}

/** What a library component's root is recognised by in an app's pages, read from its captures:
 *  the marker classes every render wears (or the attribute naming it), and the root attributes
 *  its props show as. Undefined when its root carries no mark of the convention. */
export function renderedMarkerOf(
  capture: ComponentCapture,
  convention: RenderedConvention,
): RenderedMarker | undefined {
  const base = rootOf(capture.base.html)
  if (!base) return undefined
  const variants = capture.variants.flatMap((variant) => {
    const root = variant.capture ? rootOf(variant.capture.html) : undefined
    return root ? [{ prop: variant.prop, value: variant.value, root }] : []
  })
  const roots = [base, ...variants.map((variant) => variant.root)]
  const marker: RenderedMarker = {}
  const prefix = convention.classPrefix
  if (prefix) {
    const shared = classesOf(base).filter(
      (cls) => cls.startsWith(prefix) && roots.every((root) => classesOf(root).includes(cls)),
    )
    /* a modifier (`ui-button--md`, `ui-card__body`) can look constant only because no control
       varies it: the block classes name the component, and with none the shortest does */
    const blocks = shared.filter((cls) => !MODIFIER.test(cls))
    /* the class naming this component is its marker, alone: a story's root may wear others (a
       component that renders a Button wears `ui-button` too) */
    const classes = blocks.length ? blocks : [...shared].sort((a, b) => a.length - b.length).slice(0, 1)
    if (classes.length) {
      marker.classes = classes
      marker.prefix = prefix
    }
  }
  const attribute = convention.attribute
  const value = attribute ? attrOf(base, attribute) : undefined
  if (attribute && value && roots.every((root) => attrOf(root, attribute) === value)) {
    marker.attribute = attribute
    marker.value = value
  }
  if (!marker.classes && !marker.attribute) return undefined
  const props: Record<string, string> = {}
  for (const prop of capture.props) {
    const renders = [{ root: base, value: prop.default }, ...variants.filter((variant) => variant.prop === prop.name)]
    const name = attributeOf(prop, renders, marker.attribute)
    if (name) props[name] = prop.name
  }
  if (Object.keys(props).length) marker.props = props
  return marker
}

/* ------------------------------------------------------------------ */
/* The app's side: recognising the parts in a screen                   */

/** A library component a screen may use, as its library published it. */
export interface LibraryPart {
  /** the component, by the id it keeps on every canvas that takes it up */
  id: string
  name: string
  /** the library canvas */
  canvasId: string
  template: string
  props: ComponentProp[]
  marker: RenderedMarker
}

interface LibraryPartsResult {
  html: string
  /** library component id → how many of its parts became instances */
  used: Map<string, number>
  /** parts recognised and left as captured markup, with why */
  flat: { name: string; reason: string }[]
}

const specificity = (marker: RenderedMarker) => (marker.classes?.length ?? 0) + (marker.attribute ? 1 : 0)

function wears(el: Element, marker: RenderedMarker): boolean {
  /* an attribute marks only with its value: present alone, every component would wear it */
  if (marker.attribute && (marker.value === undefined || attrOf(el, marker.attribute) !== marker.value)) return false
  if (marker.classes?.length) {
    const classes = classesOf(el)
    if (!marker.classes.every((cls) => classes.includes(cls))) return false
  }
  return !!marker.classes?.length || !!marker.attribute
}

/** The part this element is, or why it is ambiguous; undefined when it is none. */
function partOf(el: Element, parts: readonly LibraryPart[]): LibraryPart | { ambiguous: LibraryPart[] } | undefined {
  const matching = parts.filter((part) => wears(el, part.marker))
  if (matching.length < 2) return matching[0]
  const best = Math.max(...matching.map((part) => specificity(part.marker)))
  const top = matching.filter((part) => specificity(part.marker) === best)
  if (top.length === 1) return top[0]
  /* alike: the one the marker names (Button's `ui-button`, not an ArmedButton that renders one) */
  const named = top.filter((part) => markerNamesIt(part.marker, part.name))
  return named.length === 1 ? named[0] : { ambiguous: top }
}

/** A prop's value from the attribute it shows as, when it is one of the prop's values. */
function propValue(prop: ComponentProp, attribute: string | undefined): string | undefined {
  if (isBooleanProp(prop)) return attribute === undefined || attribute === 'false' ? 'false' : 'true'
  return attribute !== undefined && prop.options?.includes(attribute) ? attribute : undefined
}

const TAG_NAME = /^[a-z][a-z0-9-]*$/

function holdsDoopMarkup(el: Element): boolean {
  if (el.tagName === USE_TAG || el.attrs.some((a) => a.name.startsWith(DOOP_ATTR_PREFIX))) return true
  return el.childNodes.some((child) => isElement(child) && holdsDoopMarkup(child))
}

/** The `<doop-use>` that renders `el` exactly, as an instance of `part`, or why it cannot. */
function instanceOf(el: Element, part: LibraryPart, children: string): { markup: string } | { reason: string } {
  const root = rootOf(part.template)
  const rootKey = root && attrOf(root, DOOP_ATTR.part)
  if (!root || !rootKey) return { reason: 'its published template has no root to override' }
  if (!TAG_NAME.test(el.tagName)) return { reason: `its <${el.tagName}> cannot be an instance's root` }
  const props: Record<string, string> = {}
  const mapped = new Map(Object.entries(part.marker.props ?? {}).map(([attribute, prop]) => [prop, attribute]))
  for (const prop of part.props) {
    if (prop.type !== 'enum' && prop.type !== 'boolean') continue
    const attribute = mapped.get(prop.name) ?? `data-${prop.name}`
    if (!mapped.has(prop.name) && attrOf(el, attribute) === undefined) continue
    const value = propValue(prop, attrOf(el, attribute))
    if (value !== undefined) props[prop.name] = value
  }
  /* the root as captured: its attributes over the template's, the template's others taken off.
     An enum prop's data-<prop> is the engine's to write while it says what was captured; where it
     does not (`data-full=""`, or none at all, read by a `[data-full]` rule) the captured one stands,
     which the root override's `captured` lets it (shared/componentEngine.ts `markRoot`) */
  const attrs: Record<string, string | null> = {}
  for (const prop of part.props) if (prop.type === 'enum') attrs[`data-${prop.name}`] = null
  for (const attr of el.attrs) attrs[attr.name] = attr.value
  const stamped = new Set<string>()
  for (const prop of part.props) {
    const name = `data-${prop.name}`
    if (prop.type !== 'enum') continue
    stamped.add(name)
    if (attrs[name] === (props[prop.name] ?? prop.default)) delete attrs[name]
  }
  for (const attr of root.attrs)
    if (!attr.name.startsWith(DOOP_ATTR_PREFIX) && !stamped.has(attr.name) && !(attr.name in attrs))
      attrs[attr.name] = null
  const override: PartOverride = {
    attrs,
    html: children,
    captured: true,
    ...(el.tagName !== root.tagName ? { tag: el.tagName } : {}),
  }
  let tag = `<${USE_TAG} component="${escapeAttr(part.id)}"`
  for (const [name, value] of Object.entries(props).sort(([a], [b]) => a.localeCompare(b)))
    tag += ` ${name}="${escapeAttr(value)}"`
  tag += ` overrides="${escapeAttr(JSON.stringify({ [rootKey]: override }))}"`
  return { markup: `${tag}></${USE_TAG}>` }
}

/**
 * A screen's markup with every library part it holds written as an instance of its library
 * component (the screen's own root is never one: the screen is its own component). Parts inside
 * a part become instances too, inside its children.
 */
export function useLibraryParts(html: string, parts: readonly LibraryPart[]): LibraryPartsResult {
  const used = new Map<string, number>()
  const flat: LibraryPartsResult['flat'] = []
  const fragment = parseFragment(html)
  const screen = fragment.childNodes.find(isElement)
  if (!screen || !parts.length) return { html, used, flat }

  const visit = (parent: Element | Tree.Template['content']) => {
    parent.childNodes.forEach((child, at) => {
      if (!isElement(child)) return
      const found = partOf(child, parts)
      if (!found) return visit(child)
      if ('ambiguous' in found) {
        flat.push({
          name: found.ambiguous.map((part) => part.name).join(' / '),
          reason: 'more than one library component is marked this way',
        })
        return visit(child)
      }
      if (holdsDoopMarkup(child)) {
        flat.push({ name: found.name, reason: 'the screen binds a prop or slot inside it' })
        return visit(child)
      }
      visit(child)
      const made = instanceOf(child, found, serialize(child))
      if ('reason' in made) {
        flat.push({ name: found.name, reason: made.reason })
        return
      }
      const use = parseFragment(made.markup).childNodes.find(isElement)!
      use.parentNode = parent as Element
      parent.childNodes[at] = use
      used.set(found.id, (used.get(found.id) ?? 0) + 1)
    })
  }
  visit(screen)
  return { html: used.size ? serializeOuter(screen) : html, used, flat }
}
