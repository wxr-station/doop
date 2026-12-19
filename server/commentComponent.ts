import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { parseHtml } from '../shared/componentEngine.ts'
import { findComponent } from '../shared/components.ts'
import { DOOP_ATTR } from '../shared/doopAttrs.ts'
import type { Frame } from '../shared/types.ts'
import type { CommentComponent } from '../shared/webhooks.ts'
import { htmlLoaded } from './frameHtml.ts'
import { canvasLink } from './links.ts'
import { store } from './store.ts'

/**
 * Which component a commented element belongs to, for the comment's webhook deliveries: the
 * innermost instance around it, and the innermost one whose component comes from a workspace
 * library (an app's screen built from a shared library's parts, shared/libraryParts.ts), so a
 * receiver can route the comment to that library.
 */

type Element = Tree.Element
type ParentNode = Tree.ParentNode
const isElement = (node: Tree.Node): node is Element => 'tagName' in node
const attrOf = (el: Element, name: string) => el.attrs.find((a) => a.name === name)?.value

/** The instances around the element with this id, innermost first: [component id, instance id]. */
function instancesAround(html: string, elementId: string): [string, string | undefined][] {
  const doc = parseHtml(html)
  const path: Element[] = []
  const find = (node: ParentNode): boolean => {
    for (const child of node.childNodes) {
      if (!isElement(child)) continue
      path.push(child)
      if (attrOf(child, DOOP_ATTR.id) === elementId) return true
      if (find(child)) return true
      path.pop()
    }
    return false
  }
  if (!find(doc)) return []
  return path.reverse().flatMap((el) => {
    const component = attrOf(el, DOOP_ATTR.instance)
    return component ? [[component, attrOf(el, DOOP_ATTR.id)] as [string, string | undefined]] : []
  })
}

/** The component behind an instance, as a delivery names it. */
function described(canvasId: string, componentId: string, instanceId: string | undefined): CommentComponent | null {
  const def = findComponent(store.canvasIfLoaded(canvasId)?.components ?? [], componentId)
  if (!def) return null
  const source = def.source?.library ? def.source : undefined
  return {
    id: def.id,
    name: def.name,
    instanceId: instanceId ?? null,
    library: source
      ? {
          canvasId: source.canvasId,
          canvasName: store.canvasIfLoaded(source.canvasId)?.name ?? null,
          componentId: source.componentId,
          url: `${canvasLink(source.canvasId)}?component=${encodeURIComponent(source.componentId)}`,
        }
      : null,
  }
}

/** The commented element's component, and its library component: null where there is none, or
 *  where the frame's HTML is not in memory to tell (a reply on a page nobody has open). */
export function commentedComponents(
  frame: Frame | undefined,
  elementId: string | undefined,
): { component: CommentComponent | null; libraryComponent: CommentComponent | null } {
  const none = { component: null, libraryComponent: null }
  if (!frame || !elementId || !htmlLoaded(frame)) return none
  let around: (CommentComponent | null)[]
  try {
    around = instancesAround(frame.html, elementId).map(([componentId, instanceId]) =>
      described(frame.canvasId, componentId, instanceId),
    )
  } catch (error) {
    /* a delivery goes out without it rather than not at all */
    console.error('[webhooks] could not read the commented element’s component', error)
    return none
  }
  return {
    component: around[0] ?? null,
    libraryComponent: around.find((entry) => entry?.library) ?? null,
  }
}
