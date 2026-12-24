import type { ComponentDef, InstanceOverrides, PartOverride } from './components.ts'

/**
 * The root of an instance drawn as captured (shared/libraryParts.ts), whatever its component has
 * become since. The capture is an override of the root as an element, so it is found by its
 * `captured` mark, never by its part key: a library whose root became another element publishes
 * another key, and a capture looked up by it is lost to the library's sample content.
 *
 * A capture made now holds its whole root: the tag, every attribute, and in `follows` the enum
 * props whose `data-<prop>` the engine still writes. An older one (no `follows`) left out what
 * equalled the template it was drawn over, so that root is kept when the component is first
 * updated (`ComponentDef.source.capturedOver`) and fills in what the capture does not say. Pure.
 */

type Parts = InstanceOverrides['parts']

/** A template's root, as an older capture relies on it. */
interface CapturedOver {
  tag: string
  attrs: Record<string, string>
  /** its enum props and their defaults, each shown as `data-<prop>` */
  enums: Record<string, string>
}

/** The roots a component keeps for its older captures, by part key, and the first revision drawn
 *  with them: an instance marked with an earlier one was drawn on that revision's own root. */
export interface KeptRoots {
  since: number
  roots: Record<string, CapturedOver>
}

/** What a revision of a component gives a captured root to stand on. */
export type CapturedOn = Pick<ComponentDef, 'template' | 'props' | 'rev'> & Partial<Pick<ComponentDef, 'source'>>

/** The key an instance's captured root is kept under, or undefined when it is not drawn as captured. */
export function capturedKeyOf(parts: Parts): string | undefined {
  return Object.entries(parts ?? {}).find(([, part]) => part?.captured)?.[0]
}

/** Reads a template's root: its part key, its tag and its attributes, Doop's own left out. */
export type ReadRoot = (
  template: string,
) => { key: string | undefined; tag: string; attrs: Record<string, string> } | undefined

/* the root for a capture whose key no kept state of the component has */
const ANY_KEY = ''

function overOf(state: CapturedOn, readRoot: ReadRoot): [string | undefined, CapturedOver] | undefined {
  const root = readRoot(state.template)
  if (!root) return undefined
  const enums: Record<string, string> = {}
  for (const prop of state.props) if (prop.type === 'enum') enums[prop.name] = prop.default ?? ''
  return [root.key, { tag: root.tag, attrs: root.attrs, enums }]
}

/** The roots older captures of this component may have been drawn over, as revision `since` is about
 *  to replace its markup: the newest kept state with each key. Kept once, from then on. */
export function keptRootsFor(def: ComponentDef, since: number, readRoot: ReadRoot): KeptRoots {
  if (def.source?.capturedOver) return def.source.capturedOver
  const roots: Record<string, CapturedOver> = {}
  for (const state of [...def.history, def]) {
    const over = overOf(state, readRoot)
    if (!over) continue
    if (over[0]) roots[over[0]] = over[1]
    roots[ANY_KEY] = over[1]
  }
  return { since, roots }
}

/** The root an older capture under `key` was drawn over. */
function drawnOver(key: string, on: CapturedOn, readRoot: ReadRoot): CapturedOver | undefined {
  const kept = on.source?.capturedOver
  if (kept && kept.since <= on.rev) return kept.roots[key] ?? kept.roots[ANY_KEY]
  /* drawn before roots were kept. Never read from `history`: it is in memory only at times, and
     a stored reference must render the same whenever it is read */
  return overOf(on, readRoot)?.[1]
}

/** `follows` of a capture, or undefined on an older one (and on one written wrong). */
function followsOf(part: PartOverride | undefined): string[] | undefined {
  const follows: unknown = part?.follows
  return Array.isArray(follows) && follows.every((name) => typeof name === 'string') ? follows : undefined
}

/** The enum props whose `data-<prop>` on a captured root shows the instance's prop. Any other is an
 *  attribute of the root like the rest. */
export function followedProps(key: string, parts: Parts, on: CapturedOn, readRoot: ReadRoot): Set<string> {
  const part = parts?.[key]
  const follows = followsOf(part) ?? Object.keys(drawnOver(key, on, readRoot)?.enums ?? {})
  return new Set(follows.filter((name) => !Object.hasOwn(part?.attrs ?? {}, `data-${name}`)))
}

const asHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Overrides with one made under the template's own root key (what `get_component` shows, and a
 *  `<doop-use>`'s own attributes) put into the captured root it is about, over what that says: the
 *  root has one place for edits, which the component's next key does not move. */
export function withOneRoot(overrides: InstanceOverrides, rootKey: string | undefined): InstanceOverrides {
  const key = capturedKeyOf(overrides.parts)
  const own = rootKey === undefined || rootKey === key ? undefined : overrides.parts?.[rootKey]
  if (key === undefined || !own) return overrides
  const { [rootKey!]: _own, ...parts } = overrides.parts!
  const { style: before, ...captured } = parts[key]!
  const html = own.html ?? own.slot ?? (own.text === undefined ? undefined : asHtml(own.text))
  /* a style attribute written whole replaces the declarations set before it */
  const style = { ...(Object.hasOwn(own.attrs ?? {}, 'style') ? {} : before), ...own.style }
  parts[key] = {
    ...captured,
    ...(own.attrs ? { attrs: { ...captured.attrs, ...own.attrs } } : {}),
    ...(Object.keys(style).length ? { style } : {}),
    ...(own.tag === undefined ? {} : { tag: own.tag }),
    ...(html === undefined ? {} : { html }),
  }
  return { ...overrides, parts }
}

/**
 * The override that makes the root of `on`'s template the captured one: the capture's tag and
 * attributes, and nothing else the template's root has.
 */
export function capturedRoot(
  key: string,
  parts: NonNullable<Parts>,
  props: Record<string, string> | undefined,
  on: CapturedOn,
  readRoot: ReadRoot,
): PartOverride {
  const part = parts[key]!
  const root = readRoot(on.template)
  const attrs: Record<string, string | null> = {}
  for (const name of Object.keys(root?.attrs ?? {})) attrs[name] = null
  /* `markRoot` writes an enum prop's data-<prop> only where the override does not speak of it */
  const defaults: Record<string, string> = {}
  for (const prop of on.props) {
    if (prop.type !== 'enum') continue
    attrs[`data-${prop.name}`] = null
    defaults[prop.name] = prop.default ?? ''
  }
  let tag = part.tag
  let follows = followsOf(part)
  if (!follows) {
    const over = drawnOver(key, on, readRoot)
    tag ??= over?.tag
    Object.assign(attrs, over?.attrs)
    Object.assign(defaults, over?.enums)
    follows = Object.keys(over?.enums ?? {})
  }
  for (const name of follows) {
    const value = props?.[name] ?? defaults[name]
    if (value) attrs[`data-${name}`] = value
  }
  Object.assign(attrs, part.attrs)
  return { ...part, attrs, ...(tag ? { tag } : {}) }
}
