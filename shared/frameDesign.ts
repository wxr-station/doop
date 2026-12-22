import type { ComponentDef } from './components.ts'
import { DOOP_ATTR } from './doopAttrs.ts'
import { sameLibraryFaces, splitLibraryFaces, type CustomFont } from './fonts.ts'
import { sourceOf } from './frameCompose.ts'
import { hostIconLinks } from './hostedIcons.ts'
import { splitWebFontLink } from './webFonts.ts'

/**
 * Whether two documents of a frame are the same design: equal but for what Doop itself writes
 * into a frame. That is the library's `@font-face` rules, the hosted-font link, the token block,
 * component stylesheets and head tags, and Iconify hotlinks pointed at Doop's copies. A frame
 * saved as it stands gains these whenever the canvas has changed since its last write, and
 * nobody edited the design, so sign-off stands (shared/frameFields.ts `isDesignChange`).
 *
 * Only what Doop could have written is looked past. Anything else is the author's, wherever it
 * sits: a rule of their own inside the managed font block, or a face the library does not have,
 * is a design change. So is a face the frame loses that the library can no longer give it.
 */

/** What a canvas supplies to its frames, as far as telling its part from the author's goes. */
export interface DesignSources {
  components: readonly ComponentDef[]
  fonts: readonly CustomFont[]
  iconOrigin?: string
}

/** The mains this document holds with a stylesheet block of their own: written into the frame,
 *  that block is where the author edits the component's CSS. */
function styledMains(html: string): Set<string> {
  if (!html.includes(DOOP_ATTR.componentCss)) return new Set()
  const mains = [...html.matchAll(new RegExp(`\\s${DOOP_ATTR.component}="([^"]+)"`, 'g'))].map((match) => match[1]!)
  return new Set(mains.filter((id) => html.includes(`${DOOP_ATTR.componentCss}="${id}"`)))
}

/** Is `next`, a document as a write leaves it, the design `before` was? */
export function sameDesign(next: string, before: string, { components, fonts, iconOrigin }: DesignSources): boolean {
  if (next === before) return true
  /* where both documents carry a main's stylesheet, a difference in it is an edit */
  const styledBefore = styledMains(before)
  const mains = new Set([...styledMains(next)].filter((id) => styledBefore.has(id)))
  const split = (html: string) => {
    const source = sourceOf(iconOrigin ? hostIconLinks(html, iconOrigin) : html, components, mains)
    const { rest, link, own } = splitWebFontLink(source)
    return { link, own, ...splitLibraryFaces(rest) }
  }
  const now = split(next)
  const was = split(before)
  if (now.design !== was.design || !sameLibraryFaces(now.faces, was.faces, fonts)) return false
  /* Doop leaves a link in its own form, or none. An edited one it kept is the author's */
  return now.link === was.link || now.own
}
