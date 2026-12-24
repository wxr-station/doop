import type { ComponentDef, InstanceOverrides, PartOverride } from './components.ts'

/**
 * The root of an instance drawn as captured (shared/libraryParts.ts), whatever its component has
 * become since. The capture is one record, the part override marked `captured`: the root's tag,
 * all its attributes and its content, the names of the props it was captured with (`props`) and
 * those of them whose `data-<prop>` shows the prop (`follows`). The root is drawn from it alone.
 * The template of the day gives it no attribute, no binding and no default, and its part key says
 * nothing about it, so a library whose root becomes another element changes nothing here. Whatever
 * edits the root, under any key a root of the component has had, edits the record (`withOneRecord`).
 *
 * An older record (no `follows`) left out what equalled the template it was drawn over. The roots
 * the component had are kept at its first update after that (`ComponentDef.source.capturedOver`)
 * and complete such a record as it is drawn. The stored one is left as it is: a frame at rest and
 * the screen it places must go on saying the same. Pure.
 */

type Parts = InstanceOverrides['parts']

/** A template's root, as an older capture relies on it. */
interface CapturedOver {
  tag: string
  attrs: Record<string, string>
  /** its enum props and their defaults (null: none), each shown as `data-<prop>` */
  enums: Record<string, string | null>
}

/** What a component keeps for its older captures: its roots by part key, the names of the props it
 *  has had, and the first revision drawn with them. An instance marked with an earlier revision was
 *  drawn on that revision's own root. */
export interface KeptRoots {
  since: number
  /** oldest first: a list, since the database does not keep the order of an object's keys */
  roots: [key: string, root: CapturedOver][]
  props: string[]
}

/** The revision of a component a captured instance is read or drawn at. */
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
  const enums: CapturedOver['enums'] = {}
  for (const prop of state.props) if (prop.type === 'enum') enums[prop.name] = prop.default ?? null
  return [root.key, { tag: root.tag, attrs: root.attrs, enums }]
}

/** The roots older captures of this component may have been drawn over, as revision `since` is about
 *  to replace its markup: the newest kept state with each key. Kept once, from then on. */
export function keptRootsFor(def: ComponentDef, since: number, readRoot: ReadRoot): KeptRoots {
  if (def.source?.capturedOver) return def.source.capturedOver
  const roots = new Map<string, CapturedOver>()
  const props = new Set<string>()
  for (const state of [...def.history, def]) {
    for (const prop of state.props) props.add(prop.name)
    const over = overOf(state, readRoot)
    if (!over) continue
    if (over[0]) roots.set(over[0], over[1])
    roots.set(ANY_KEY, over[1])
  }
  return { since, roots: [...roots], props: [...props] }
}

function keptAt(on: CapturedOn): KeptRoots | undefined {
  const kept = on.source?.capturedOver
  return kept && kept.since <= on.rev ? kept : undefined
}

/** The root an older capture under `key` was drawn over. */
function drawnOver(key: string, on: CapturedOn, readRoot: ReadRoot): CapturedOver | undefined {
  const kept = keptAt(on)
  if (kept) {
    const roots = new Map(kept.roots)
    return roots.get(key) ?? roots.get(ANY_KEY)
  }
  /* drawn before roots were kept. Never read from `history`: it is in memory only at times, and
     a stored reference must render the same whenever it is read */
  return overOf(on, readRoot)?.[1]
}

const namesIn = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((name) => typeof name === 'string') ? value : undefined

/** Whether a captured part is a whole record, not an older one the kept roots complete. */
export const isWholeRecord = (part: PartOverride | undefined) => namesIn(part?.follows) !== undefined

/** What an attribute of a captured `<doop-use>` is. A name alone cannot tell a prop the library has
 *  dropped from an attribute somebody added, so the record says which props it was captured with. */
export function capturedAttribute(
  part: PartOverride,
  name: string,
  value: string,
  on: CapturedOn,
): 'prop' | 'unknown' | undefined {
  if (isWholeRecord(part)) return namesIn(part.props)?.includes(name) ? 'prop' : undefined
  if (keptAt(on)?.props.includes(name) || on.props.some((prop) => prop.name === name)) return 'prop'
  /* an older capture says no names. One that is no prop now may be of a revision no longer kept,
     so it stays, reported; `data-` and `aria-` ones when the captured root shows the same */
  if (/^(?:data|aria)-/.test(name)) return part.attrs?.[name] === value ? 'prop' : undefined
  return 'unknown'
}

const asHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** An override of a root as an element, put into the record. What tools send may hold a null: it says
 *  nothing of the tag or the content, which a root always has. */
function editedRecord(record: PartOverride, edit: PartOverride): PartOverride {
  const { style: before, ...rest } = record
  const text = edit.text ?? undefined
  const html = edit.html ?? edit.slot ?? (text === undefined ? undefined : asHtml(text))
  /* a style attribute written whole replaces the declarations set before it */
  const style = { ...(Object.hasOwn(edit.attrs ?? {}, 'style') ? {} : before), ...edit.style }
  return {
    ...rest,
    ...(edit.attrs ? { attrs: { ...rest.attrs, ...edit.attrs } } : {}),
    ...(Object.keys(style).length ? { style } : {}),
    ...(edit.tag ? { tag: edit.tag } : {}),
    ...(typeof html === 'string' ? { html } : {}),
  }
}

const classesOf = (value: string | null | undefined) => (value ?? '').split(/\s+/).filter(Boolean)

/** `current` with the classes that `to` added to `from`, and without the ones it took off. */
function withClassEdit(current: string | undefined, from: string | undefined, to: string | null): string | null {
  if ((current ?? '') === (from ?? '')) return to
  const [before, after] = [classesOf(from), classesOf(to)]
  const kept = classesOf(current).filter((name) => after.includes(name) || !before.includes(name))
  return [...new Set([...kept, ...after.filter((name) => !before.includes(name))])].join(' ') || null
}

/** The root's part keys a component is known to have had, each with that root's class. */
function rootsKnown(on: CapturedOn, readRoot: ReadRoot): Map<string, string | undefined> {
  const known = new Map<string, string | undefined>()
  for (const [key, root] of keptAt(on)?.roots ?? []) if (key) known.set(key, root.attrs.class)
  const root = readRoot(on.template)
  if (root?.key) known.set(root.key, root.attrs.class)
  return known
}

/** Whether `key` names the root of this captured instance: the record's own key, or any its
 *  component's root has had. */
export function namesCapturedRoot(parts: Parts, key: string, on: CapturedOn, readRoot: ReadRoot): boolean {
  return key === capturedKeyOf(parts) || rootsKnown(on, readRoot).has(key)
}

/** A captured instance's overrides in their one form: an override under another key of the root is
 *  put into the record, over what that says, and the record names the instance's props. */
export function withOneRecord(overrides: InstanceOverrides, on: CapturedOn, readRoot: ReadRoot): InstanceOverrides {
  const key = capturedKeyOf(overrides.parts)
  if (key === undefined) return overrides
  const parts = { ...overrides.parts }
  let record = parts[key]!
  for (const [other, over] of rootsKnown(on, readRoot)) {
    const own = other === key ? undefined : parts[other]
    if (!own) continue
    delete parts[other]
    /* an older version drew the library's root in place of the capture once their keys parted, so
       a class set there is that root's, and what was changed about it is the edit */
    const edit =
      !isWholeRecord(record) && own.attrs?.class !== undefined
        ? {
            ...own,
            attrs: {
              ...own.attrs,
              class: withClassEdit(
                drawnRecord(key, record, overrides.props, on, readRoot).class,
                over,
                own.attrs.class,
              ),
            },
          }
        : own
    record = editedRecord(record, edit)
  }
  const follows = namesIn(record.follows)
  if (!follows) return { ...overrides, parts: { ...parts, [key]: record } }
  const props = { ...overrides.props }
  /* cleared: the component's default from here on, as one more value of the capture */
  for (const name of follows) {
    const value = props[name] ?? on.props.find((prop) => prop.name === name)?.default
    if (value !== undefined) props[name] = value
  }
  parts[key] = {
    ...record,
    attrs: Object.fromEntries(Object.entries(record.attrs ?? {}).filter(([, value]) => value !== null)),
    follows: follows.filter((name) => props[name] !== undefined && !Object.hasOwn(record.attrs ?? {}, `data-${name}`)),
    props: Object.keys(props).sort(),
  }
  return { ...(Object.keys(props).length ? { props } : {}), parts }
}

/** Every edit of a captured root goes through here. `class: 'edit'` takes a changed class as what was
 *  added to and taken off `from`, the class it was changed on; otherwise it replaces the captured one. */
export function withRootEdit(
  overrides: InstanceOverrides,
  edit: PartOverride,
  on: CapturedOn,
  readRoot: ReadRoot,
  from?: { class: string | undefined },
): InstanceOverrides {
  const one = withOneRecord(overrides, on, readRoot)
  const key = capturedKeyOf(one.parts)
  if (key === undefined) return overrides
  const record = one.parts![key]!
  const changed = edit.attrs?.class
  const attrs =
    from && changed !== undefined
      ? {
          ...edit.attrs,
          class: withClassEdit(drawnRecord(key, record, one.props, on, readRoot).class, from.class, changed),
        }
      : edit.attrs
  const next = editedRecord(record, { ...edit, ...(attrs ? { attrs } : {}) })
  return withOneRecord({ ...one, parts: { ...one.parts, [key]: next } }, on, readRoot)
}

/** The enum props whose `data-<prop>` on the drawn root shows the instance's prop. */
export function followedProps(key: string, part: PartOverride, on: CapturedOn, readRoot: ReadRoot): Set<string> {
  const follows = namesIn(part.follows) ?? Object.keys(drawnOver(key, on, readRoot)?.enums ?? {})
  return new Set(follows.filter((name) => !Object.hasOwn(part.attrs ?? {}, `data-${name}`)))
}

/** The attributes a record draws: the class, those that show a prop, then the rest by name, whatever
 *  order the record came in (a marker's is sorted). */
function drawnRecord(
  key: string,
  part: PartOverride,
  props: Record<string, string> | undefined,
  on: CapturedOn,
  readRoot: ReadRoot,
): Record<string, string> {
  const over = isWholeRecord(part) ? undefined : drawnOver(key, on, readRoot)
  const attrs: Record<string, string | null> = { ...over?.attrs, ...part.attrs }
  const shown = new Set<string>()
  for (const name of followedProps(key, part, on, readRoot)) {
    const value = props?.[name] ?? over?.enums[name]
    /* an empty value is one, `data-tone=""` */
    if (value === undefined || value === null) continue
    attrs[`data-${name}`] = value
    shown.add(`data-${name}`)
  }
  const place = (name: string) => (name === 'class' ? 0 : shown.has(name) ? 1 : 2)
  return Object.fromEntries(
    Object.entries(attrs)
      .filter((entry): entry is [string, string] => entry[1] !== null)
      .sort(([a], [b]) => place(a) - place(b) || (a < b ? -1 : 1)),
  )
}

/** What a captured root is drawn as: put on an element with nothing of its own. */
export function capturedRoot(
  key: string,
  overrides: InstanceOverrides,
  on: CapturedOn,
  readRoot: ReadRoot,
): Pick<PartOverride, 'tag' | 'attrs' | 'style' | 'html'> {
  const part = overrides.parts![key]!
  const tag = part.tag ?? (isWholeRecord(part) ? undefined : drawnOver(key, on, readRoot)?.tag)
  return {
    ...(tag ? { tag } : {}),
    attrs: drawnRecord(key, part, overrides.props, on, readRoot),
    ...(part.style ? { style: part.style } : {}),
    ...(part.html === undefined ? {} : { html: part.html }),
  }
}
