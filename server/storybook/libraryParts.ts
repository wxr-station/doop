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

/** The published components of the canvas's libraries that say how they show in a page. An
 *  instance renders the definition the canvas holds, so one it already holds linked (perhaps an
 *  older publication, until `sync_component`) is built against that: its template and props. */
async function partsFor(canvas: Canvas): Promise<{ parts: LibraryPart[]; libraryNames: Map<string, string> }> {
  await openWorkspaceLibraries(canvas)
  const libraries = librariesForCanvas(canvas)
  const parts = libraries.flatMap((library) =>
    library.components.flatMap((entry) => {
      if (!entry.code?.rendered) return []
      const held = findComponent(canvas.id, entry.id)
      const linked = held?.source?.library && held.source.canvasId === library.canvasId ? held : undefined
      return [
        {
          id: entry.id,
          name: entry.name,
          canvasId: library.canvasId,
          template: linked?.template ?? entry.template,
          props: linked?.props ?? entry.props,
          marker: entry.code.rendered,
        },
      ]
    }),
  )
  return { parts, libraryNames: new Map(libraries.map((library) => [library.canvasId, library.name])) }
}

/** Why this canvas cannot use the library component, or undefined once it holds it linked. */
async function takeUp(canvas: Canvas, part: LibraryPart, context: ToolContext): Promise<string | undefined> {
  const held = findComponent(canvas.id, part.id)
  if (held?.source?.library && held.source.canvasId === part.canvasId && held.status !== 'deleted') return undefined
  if (held && !held.source?.library) return 'this canvas has a component of its own under the same id'
  const outcome = await runOperation('storybook library part', canvas.id, () =>
    runComponentTool('import_component', { source_canvas_id: part.canvasId, component: part.id }, context),
  )
  return outcome.ok ? undefined : outcome.error
}

/**
 * Rewrites each component's markup in place (and its hash, so a screen whose parts changed is
 * written again), and answers what each used, by title. A library component that cannot be taken
 * up leaves its parts flat, said in the notes and the result of every screen holding one.
 */
export async function applyLibraryParts(
  canvas: Canvas,
  components: KitComponent[],
  context: ToolContext,
): Promise<Map<string, StorybookLibraryUse>> {
  const uses = new Map<string, StorybookLibraryUse>()
  const { parts, libraryNames } = await partsFor(canvas)
  if (!parts.length) return uses
  /* asked once a run: id → why it cannot be used here, or undefined when it can */
  const refusals = new Map<string, string | undefined>()
  const refusal = async (part: LibraryPart) => {
    if (!refusals.has(part.id)) refusals.set(part.id, await takeUp(canvas, part, context))
    return refusals.get(part.id)
  }
  for (const component of components) {
    let result = useLibraryParts(component.html, parts)
    const refused: { part: LibraryPart; why: string }[] = []
    for (const id of result.used.keys()) {
      const part = parts.find((candidate) => candidate.id === id)!
      const why = await refusal(part)
      if (why) refused.push({ part, why })
    }
    if (refused.length) {
      const out = new Set(refused.map(({ part }) => part.id))
      result = useLibraryParts(
        component.html,
        parts.filter((part) => !out.has(part.id)),
      )
      for (const { part, why } of refused)
        result.flat.push({ name: part.name, reason: `could not be used here (${why})` })
    }
    if (!result.used.size && !result.flat.length) continue
    const use: StorybookLibraryUse = {
      instances: [...result.used].map(([id, count]) => {
        const part = parts.find((candidate) => candidate.id === id)!
        return {
          componentId: id,
          name: part.name,
          libraryId: part.canvasId,
          library: libraryNames.get(part.canvasId) ?? part.canvasId,
          count,
        }
      }),
      flat: result.flat,
    }
    uses.set(component.title, use)
    for (const instance of use.instances)
      component.notes.push(
        `${instance.count} ${instance.name} from the ${instance.library} library, as ${instance.count === 1 ? 'an instance' : 'instances'} drawn as captured (a prop changed here does not restyle it)`,
      )
    for (const part of result.flat) component.notes.push(`${part.name} left as captured markup: ${part.reason}`)
    if (result.html !== component.html) {
      component.html = result.html
      component.hash = createHash('sha256').update(`${component.hash}\n${result.html}`).digest('hex').slice(0, 16)
    }
  }
  return uses
}
