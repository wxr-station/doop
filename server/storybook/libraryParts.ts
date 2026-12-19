import { createHash } from 'node:crypto'
import type { Canvas } from '../../shared/types.ts'
import { useLibraryParts, type LibraryPart } from '../../shared/libraryParts.ts'
import type { KitComponent } from '../../shared/storybookKit.ts'
import type { StorybookLibraryUse } from '../../shared/storybookSource.ts'
import { findComponent } from '../componentActions.ts'
import { librariesForCanvas, openWorkspaceLibraries } from '../componentLibrary.ts'
import { runComponentTool, type ToolContext } from '../componentTools.ts'
import { runOperation } from '../workBudget.ts'

/**
 * An app's screens, as a Storybook import builds them, with the parts its workspace's libraries
 * declare (`code.rendered`) written as instances of those library components, each taken up on
 * the canvas linked to its library first (`import_component`). Spec:
 * .context/specs/storybook-import.md, "Library parts".
 */

/** The published components of the canvas's libraries that say how they show in a page. */
async function partsFor(canvas: Canvas): Promise<{ parts: LibraryPart[]; libraryNames: Map<string, string> }> {
  await openWorkspaceLibraries(canvas)
  const libraries = librariesForCanvas(canvas)
  const parts = libraries.flatMap((library) =>
    library.components.flatMap((entry) =>
      entry.code?.rendered
        ? [
            {
              id: entry.id,
              name: entry.name,
              canvasId: library.canvasId,
              template: entry.template,
              props: entry.props,
              marker: entry.code.rendered,
            },
          ]
        : [],
    ),
  )
  return { parts, libraryNames: new Map(libraries.map((library) => [library.canvasId, library.name])) }
}

/** Why this canvas cannot use the library component, or undefined once it holds it linked. */
async function takeUp(canvas: Canvas, part: LibraryPart, context: ToolContext): Promise<string | undefined> {
  const held = findComponent(canvas.id, part.id)
  if (held?.source?.library && held.source.canvasId === part.canvasId && held.status !== 'deleted') return undefined
  if (held) return 'this canvas has a component of its own under the same id'
  const outcome = await runOperation('storybook library part', canvas.id, () =>
    runComponentTool('import_component', { source_canvas_id: part.canvasId, component: part.id }, context),
  )
  return outcome.ok ? undefined : outcome.error
}

/**
 * Rewrites each component's markup in place (and its hash, so a screen whose parts changed is
 * written again), and answers what each used, by title. A library component that cannot be taken
 * up leaves its parts flat, said in the notes and the result.
 */
export async function applyLibraryParts(
  canvas: Canvas,
  components: KitComponent[],
  context: ToolContext,
): Promise<Map<string, StorybookLibraryUse>> {
  const uses = new Map<string, StorybookLibraryUse>()
  const found = await partsFor(canvas)
  let parts = found.parts
  if (!parts.length) return uses
  const refused = new Map<string, string>()
  for (const component of components) {
    let result = useLibraryParts(component.html, parts)
    for (const id of result.used.keys()) {
      const part = parts.find((candidate) => candidate.id === id)!
      const why = await takeUp(canvas, part, context)
      if (why) refused.set(id, `${part.name}: ${why}`)
    }
    if ([...result.used.keys()].some((id) => refused.has(id))) {
      const flatNow = parts.filter((part) => refused.has(part.id))
      parts = parts.filter((part) => !refused.has(part.id))
      result = useLibraryParts(component.html, parts)
      for (const part of flatNow)
        result.flat.push({ name: part.name, reason: `could not be used here (${refused.get(part.id)})` })
    }
    if (!result.used.size && !result.flat.length) continue
    const use: StorybookLibraryUse = {
      instances: [...result.used].map(([id, count]) => {
        const part = found.parts.find((candidate) => candidate.id === id)!
        return {
          componentId: id,
          name: part.name,
          libraryId: part.canvasId,
          library: found.libraryNames.get(part.canvasId) ?? part.canvasId,
          count,
        }
      }),
      flat: result.flat,
    }
    uses.set(component.title, use)
    for (const instance of use.instances)
      component.notes.push(
        `${instance.count} ${instance.name} from the ${instance.library} library, as ${instance.count === 1 ? 'an instance' : 'instances'}`,
      )
    for (const part of result.flat) component.notes.push(`${part.name} left as captured markup: ${part.reason}`)
    if (result.html !== component.html) {
      component.html = result.html
      component.hash = createHash('sha256').update(`${component.hash}\n${result.html}`).digest('hex').slice(0, 16)
    }
  }
  return uses
}
