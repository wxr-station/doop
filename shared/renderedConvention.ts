import type { RenderedMarker } from './components.ts'

/**
 * How a published library's components mark their roots in an app's page (`rendered_as` on its
 * Storybook import), and the names that convention gives each one. Kept apart from
 * shared/libraryParts.ts, which parses markup, so the Storybook CLI bundles none of that.
 * Spec: .context/specs/storybook-import.md, "Library parts".
 */

/** How a library's components mark their roots, as its import is told. */
export interface RenderedConvention {
  /** each root wears a class starting with this: `ui-` for `ui-button` */
  classPrefix?: string
  /** each root carries this attribute, its value naming the component */
  attribute?: string
}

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
