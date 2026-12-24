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
export interface CapturedOver {
  tag: string
  attrs: Record<string, string>
  /** its enum props and their defaults, each shown as `data-<prop>` */
  enums: Record<string, string>
}

/** What a revision of a component gives a captured root to stand on. */
export type CapturedOn = Pick<ComponentDef, 'template' | 'props'> & Partial<Pick<ComponentDef, 'source'>>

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

/** The roots older captures of this component may have been drawn over, by part key, as an update
 *  is about to replace its markup: the newest kept state with each key. Kept once, from then on. */
export function capturedOverFor(def: ComponentDef, readRoot: ReadRoot): Record<string, CapturedOver> {
  if (def.source?.capturedOver) return def.source.capturedOver
  const kept: Record<string, CapturedOver> = {}
  for (const state of [...def.history, def]) {
    const over = overOf(state, readRoot)
    if (!over) continue
    if (over[0]) kept[over[0]] = over[1]
    kept[ANY_KEY] = over[1]
  }
  return kept
}

/** The root an older capture under `key` was drawn over. */
function drawnOver(key: string, on: CapturedOn, readRoot: ReadRoot): CapturedOver | undefined {
  const kept = on.source?.capturedOver
  if (kept) return kept[key] ?? kept[ANY_KEY]
  /* not updated since roots are kept. Never read from `history`: it is in memory only at times, and
     a stored reference must render the same whenever it is read */
  return overOf(on, readRoot)?.[1]
}

/** The enum props whose `data-<prop>` a captured root shows: part of the capture, so the instance
 *  keeps their values when the component no longer has the prop, or the value. */
export function capturedProps(parts: Parts, on: CapturedOn, readRoot: ReadRoot): string[] {
  const key = capturedKeyOf(parts)
  if (key === undefined) return []
  return parts?.[key]?.follows ?? Object.keys(drawnOver(key, on, readRoot)?.enums ?? {})
}

/**
 * The override that makes the root of `on`'s template the captured one: the capture's tag and
 * attributes, and nothing else the template's root has. `own` is an override made since under the
 * template's own root key, applied over it.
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
  let follows = part.follows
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
  const whole: PartOverride = { ...part, attrs, ...(tag ? { tag } : {}) }
  const own = root?.key && root.key !== key ? parts[root.key] : undefined
  if (!own) return whole
  return {
    ...whole,
    attrs: { ...attrs, ...own.attrs },
    ...(own.style ? { style: { ...whole.style, ...own.style } } : {}),
    ...(own.tag ? { tag: own.tag } : {}),
  }
}
