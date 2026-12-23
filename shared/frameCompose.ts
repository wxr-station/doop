import type { ComposedHtml } from './frameHtml.ts'
import { findComponent, isHollow, type ComponentDef } from './components.ts'
import {
  referencedTokens,
  tokenDependencyNames,
  tokensCss,
  placeTokenBlock,
  tokensUsedBy,
  type DesignToken,
} from './designTokens.ts'
import { DOOP_ATTR } from './doopAttrs.ts'
import { headSlots } from './htmlSlots.ts'

/**
 * A frame's stored HTML is its source: the design, the font faces it loads and
 * nothing the canvas supplies to every frame. What the canvas supplies is
 * composed in wherever a document is rendered or handed on as self-contained:
 *
 *  - the stylesheet of every component the document uses, `<style data-doop-component-css>`
 *  - the links and scripts those components brought, marked `data-doop-component-head`
 *  - the values of the design tokens it names, `<style data-doop-tokens>`
 *
 * `composeFrameHtml` puts them in and `stripSharedBlocks` takes them out, both at
 * string level (no parser), so the server and the browser run the same code. A
 * frame stored before this (its blocks written into it) composes to the same
 * document: stale blocks are replaced, never doubled.
 */

/** The request header by which a client says it composes frames itself: REST answers
 *  then carry frames' source. Without it they carry composed documents, as the
 *  native apps and older browser bundles expect. */
export const COMPOSES_HEADER = 'x-doop-composes-frames'

/** What a component contributes to the frames using it. */
export type SharedComponent = Pick<ComponentDef, 'id' | 'name' | 'template' | 'css' | 'head'> &
  Partial<Pick<ComponentDef, 'status' | 'createdAt'>>

/** What a canvas supplies to every one of its frames. */
export interface FrameResources {
  tokens: readonly DesignToken[]
  themes: readonly string[]
  components: readonly SharedComponent[]
}

export interface ComposeOptions {
  /** the document is still streaming in: nothing is added until its top has settled */
  partial?: boolean
}

/** A complete `<head>` or `<body>` tag: before one has arrived, the place a block
 *  would go in a document can still be a half-written tag (`<!doctype html><ht`). */
const SETTLED_TOP = /<(?:head|body)\b[^>]*>/i
const LEADING_COMMENTS = /^\s*(?:<!--[\s\S]*?-->\s*)*/
const HTML_OPEN = /^<html(?:[\s>/]|$)/i

/** Whether a stream so far is, or may still turn out to be, a whole document: it opens
 *  (after any comments) with a doctype, an `<html>` tag, a comment not yet closed, or a
 *  first tag too short to tell from `<html`. Anything else is a fragment, which
 *  create_frame accepts and agents stream, and which never gets a head or body tag. */
function mayBeDocument(html: string): boolean {
  const top = html.replace(LEADING_COMMENTS, '')
  if (!top || top.startsWith('<!') || HTML_OPEN.test(top)) return true
  return top.length < '<html'.length && '<html'.startsWith(top.toLowerCase())
}

/** Whether blocks can be placed in a document still streaming in: a fragment takes them
 *  at its start from its first chunk; a document once its head or body tag is complete. */
export function topSettled(html: string): boolean {
  return SETTLED_TOP.test(html) || !mayBeDocument(html)
}

/** Every component an instance in this document uses, nested ones included. */
export function usedComponentIds(html: string): Set<string> {
  const ids = new Set<string>()
  /* the leading space: an element's attribute, not a selector in a stylesheet */
  for (const match of html.matchAll(new RegExp(`\\s${DOOP_ATTR.instance}="([^"]+)"`, 'g'))) ids.add(match[1]!)
  return ids
}

/** These components and every one their templates are built from, deleted ones
 *  included (their instances still wear their styles), dependencies first. */
export function componentClosure<T extends SharedComponent>(ids: Iterable<string>, defs: readonly T[]): T[] {
  const seen = new Map<string, T>()
  const stack = [...ids]
  for (let id = stack.pop(); id; id = stack.pop()) {
    if (seen.has(id)) continue
    const def = defs.find((candidate) => candidate.id === id)
    if (!def) continue
    seen.set(id, def)
    for (const match of def.template.matchAll(/component="([^"]+)"/g)) {
      const nested = findComponent(defs, match[1] ?? '')
      if (nested) stack.push(nested.id)
    }
  }
  /* dependencies first, so a nested component's rules come before the ones built on them */
  return [...seen.values()].reverse()
}

/** The components whose blocks this document carries when composed. */
export function componentsUsedBy<T extends SharedComponent>(html: string, defs: readonly T[]): T[] {
  if (!defs.length || !html.includes(DOOP_ATTR.instance)) return []
  return componentClosure(usedComponentIds(html), defs)
}

/** Everything a component put in the head: its stylesheet, and the links and scripts it brought.
 *  The stylesheets of the components in `keep` stay. */
export function stripComponentHead(html: string, keep: ReadonlySet<string> = new Set()): string {
  if (!html.includes(DOOP_ATTR.componentCss) && !html.includes(DOOP_ATTR.componentHead)) return html
  return html
    .replace(
      new RegExp(`<style[^>]*\\b${DOOP_ATTR.componentCss}="([^"]*)"[^>]*>[\\s\\S]*?</style>\\n?`, 'gi'),
      (block, id: string) => (keep.has(id) ? block : ''),
    )
    .replace(
      new RegExp(`<script[^>]*\\s${DOOP_ATTR.componentHead}(?:="[^"]*")?[\\s>][^>]*>[\\s\\S]*?</script>\\n?`, 'gi'),
      '',
    )
    .replace(new RegExp(`<link[^>]*\\s${DOOP_ATTR.componentHead}(?:="[^"]*")?[\\s>/][^>]*>\\n?`, 'gi'), '')
}

/** A head tag with the mark that says a component brought it, so `frameHeadTags` and the next
 *  `syncComponentHead` can tell it from the frame's own. */
function markedHeadTag(tag: string): string {
  return tag.replace(/^<(link|script)\b/i, `<$1 ${DOOP_ATTR.componentHead}`)
}

/** An instance's opening tag up to its overrides marker (`markRoot` in shared/componentEngine.ts
 *  writes the instance's id before it). */
const CAPTURED_MARK = '&quot;captured&quot;:true'
const MARKED_INSTANCE = new RegExp(
  `\\s${DOOP_ATTR.instance}="([^"]+)"(?:\\s+[^\\s=>"]+(?:="[^"]*")?)*?\\s+${DOOP_ATTR.overrides}="([^"]*)"`,
  'g',
)

/** How many instances of each component this document draws as captured (shared/libraryParts.ts). */
function capturedCounts(html: string): Map<string, number> {
  const counts = new Map<string, number>()
  if (!html.includes(CAPTURED_MARK)) return counts
  for (const [, id = '', overrides = ''] of html.matchAll(MARKED_INSTANCE))
    if (overrides.includes(CAPTURED_MARK) && marksCaptured(overrides)) counts.set(id, (counts.get(id) ?? 0) + 1)
  return counts
}

/** Whether an overrides marker says its own instance is captured, not a hidden part it keeps. */
function marksCaptured(overrides: string): boolean {
  try {
    const parts: unknown = JSON.parse(overrides.replace(/&quot;/g, '"').replace(/&amp;/g, '&'))
    return Object.values(parts as Record<string, { captured?: unknown } | null>).some((part) => part?.captured === true)
  } catch {
    return false
  }
}

/**
 * Each component's stylesheet by where this document loads it. An instance drawn as captured is a
 * screen's own markup, which the screen's rules style: its component's rules weigh the same
 * (`:where()` scoping), so they come `first`, before the other components' sheets, and only fill in
 * what the screen leaves out. In the frame holding the screen's main its rules are the frame's
 * (`COMPONENT_SOURCE`), and they come before those. A component that also has other
 * instances here keeps a sheet `inPlace` for those. Taking an instance for a captured one by
 * mistake costs it its place in the order, never its rules.
 */
function sheetsFor(html: string, defs: readonly SharedComponent[]) {
  const first = new Map<string, string>()
  const inPlace = new Map<string, string>()
  const captured = capturedCounts(html)
  for (const { id, css } of defs) {
    if (!css.trim()) continue
    const count = captured.get(id)
    if (!count) inPlace.set(id, css)
    else if (count === html.split(` ${DOOP_ATTR.instance}="${id}"`).length - 1) first.set(id, css)
    else {
      const scope = `[${DOOP_ATTR.instance}="${id}"]`
      const mark = `:where([${DOOP_ATTR.overrides}*='"captured":true'])`
      first.set(id, css.replaceAll(scope, `${scope}${mark}`))
      inPlace.set(id, css.replaceAll(scope, `${scope}:not(${mark})`))
    }
  }
  return { first, inPlace }
}

const sheetBlock = (id: string, css: string) => `<style ${DOOP_ATTR.componentCss}="${id}">\n${css}\n</style>`

/** Put exactly the component stylesheets this document needs into its head. */
export function syncComponentHead(html: string, defs: readonly SharedComponent[]): string {
  /* a hollow component has no stylesheet to put back: its instances keep the one they have */
  const stripped = stripComponentHead(html, new Set(defs.filter(isHollow).map((def) => def.id)))
  const { first, inPlace } = sheetsFor(html, defs)
  const brought = new Set<string>()
  const blocksOf = (sheets: ReadonlyMap<string, string>, used: readonly SharedComponent[]) =>
    used.flatMap((def) => {
      /* a tag the frame has of its own, or one another component already brought, is not repeated */
      const tags = def.head.filter((tag) => !stripped.includes(tag) && !brought.has(tag))
      for (const tag of tags) brought.add(tag)
      const css = sheets.get(def.id)
      return [...tags.map(markedHeadTag), ...(css ? [sheetBlock(def.id, css)] : [])]
    })
  const early = blocksOf(
    first,
    defs.filter((def) => first.has(def.id)),
  )
  const blocks = blocksOf(inPlace, defs)
  const source = early.length ? stripped.search(COMPONENT_SOURCE) : -1
  if (source < 0) {
    const all = [...early, ...blocks]
    if (!all.length) return stripped === html ? html : stripped
    return insertIntoHead(stripped, all.join('\n'))
  }
  const placed = `${stripped.slice(0, source)}${early.join('\n')}\n${stripped.slice(source)}`
  return blocks.length ? insertIntoHead(placed, blocks.join('\n')) : placed
}

/** The rules of a main written in this frame (`mainFrameDoc` in shared/componentCommands.ts). */
const COMPONENT_SOURCE = new RegExp(`<style\\b[^>]*\\s${DOOP_ATTR.componentSource}=`, 'i')

export function insertIntoHead(html: string, block: string): string {
  const { start, headOpenEnd, headClose, bodyStart } = headSlots(html)
  const insert = (at: number, text: string) => `${html.slice(0, at)}${text}${html.slice(at)}`
  if (headClose !== undefined) return insert(headClose, `${block}\n`)
  if (headOpenEnd !== undefined) return insert(headOpenEnd, `\n${block}`)
  if (bodyStart !== undefined) return insert(bodyStart, `<head>\n${block}\n</head>`)
  return insert(start, `${block}\n`)
}

const TOKEN_BLOCKS = new RegExp(`<style\\b[^>]*\\b${DOOP_ATTR.tokens}\\b[^>]*>[\\s\\S]*?</style>`, 'gi')

/** The hollow components this document has instances of: their stylesheets are the
 *  only copy left, so they stay in the frame (shared/components.ts `isHollow`). */
function hollowIdsIn(html: string, defs: readonly SharedComponent[]): Set<string> {
  return new Set(
    componentsUsedBy(html, defs)
      .filter(isHollow)
      .map((def) => def.id),
  )
}

/**
 * The source of a document: without the component stylesheets, the head tags components
 * brought and the token block. The stylesheets of the components in `keep` stay (the
 * hollow ones, see `hollowIdsIn`). Returns the input itself when it carries none.
 */
export function stripSharedBlocks(html: string, keep: ReadonlySet<string> = new Set()): string {
  return stripTokenBlocks(stripComponentHead(html, keep))
}

function stripTokenBlocks(html: string): string {
  return html.includes(DOOP_ATTR.tokens) ? html.replace(TOKEN_BLOCKS, '') : html
}

/** The source of a document on a canvas with these components. The stylesheets of the
 *  components in `keep` stay too. */
export function sourceOf(
  html: string,
  components: readonly SharedComponent[],
  keep: ReadonlySet<string> = new Set(),
): string {
  return stripSharedBlocks(html, new Set([...hollowIdsIn(html, components), ...keep]))
}

/** A composed document as a frame is stored: its source where frames are stored lean (the
 *  server's `DOOP_LEAN_FRAME_STORAGE`), else the document itself. */
export function storedForm(composed: string, components: readonly SharedComponent[], leanFrames: boolean): string {
  return leanFrames ? sourceOf(composed, components) : composed
}

/** Would storing `next` (already in stored form) change a frame now holding `current`? A frame
 *  still holding blocks from before lean storage is unchanged when its source is: a
 *  shared-style change is no reason to write it. */
export function sameSource(
  next: string,
  current: string,
  components: readonly SharedComponent[],
  leanFrames: boolean,
): boolean {
  if (next === current) return true
  return leanFrames && next === sourceOf(current, components)
}

export interface ComposedFrame {
  html: ComposedHtml
  /** what the canvas supplied to it: equal for two compositions exactly when the same
   *  stylesheets, head tags and token values went in, whatever the source was */
  shared: string
}

/**
 * The self-contained document, with what was put into it as a value to compare: the source
 * with the stylesheets and head tags of the components it uses at the end of its head (for a
 * captured part's, see `sheetsFor`), and
 * the values of the tokens it names (its components' rules included) first in it.
 * Idempotent, and the same for a source and for a document that already carries blocks,
 * whatever they held. `html` is the input itself when nothing changed.
 */
export function composeFrame(source: string, resources: FrameResources, options: ComposeOptions = {}): ComposedFrame {
  if (options.partial && !topSettled(source)) return { html: source as ComposedHtml, shared: '' }
  /* from the source every time: a token block the document already carries would
     otherwise keep the place it has, and the result depend on what was there */
  const design = stripTokenBlocks(source)
  const defs = componentsUsedBy(design, resources.components)
  const withComponents = syncComponentHead(design, defs)
  const tokens = tokensCss(tokensUsedBy(withComponents, resources.tokens), resources.themes)
  const html = placeTokenBlock(withComponents, tokens)
  const { first, inPlace } = sheetsFor(design, defs)
  const shared = [
    tokens,
    ...defs.map((def) => `${def.id}\n${def.head.join('\n')}`),
    ...[first, inPlace].flatMap((sheets) => ['', ...[...sheets].map(([id, css]) => `${id}\n${css}`)]),
  ].join('\u0000')
  return { html: (html === source ? source : html) as ComposedHtml, shared }
}

/** The self-contained document alone (`composeFrame`). */
export function composeFrameHtml(
  source: string,
  resources: FrameResources,
  options: ComposeOptions = {},
): ComposedHtml {
  return composeFrame(source, resources, options).html
}

/** What a document's composition depends on: every token it names (its components' rules
 *  included, and one the canvas does not have yet, so creating it counts), the tokens
 *  those read, and the components it uses. A change to anything else on the canvas leaves
 *  the composed document as it is. */
export function sharedDependencies(
  source: string,
  resources: FrameResources,
): { tokens: string[]; components: string[] } {
  const design = stripTokenBlocks(source)
  const defs = componentsUsedBy(design, resources.components)
  const withComponents = syncComponentHead(design, defs)
  const tokens = tokenDependencyNames(withComponents, resources.tokens)
  for (const name of referencedTokens(withComponents)) tokens.add(name)
  return { tokens: [...tokens], components: defs.map((def) => def.id) }
}
