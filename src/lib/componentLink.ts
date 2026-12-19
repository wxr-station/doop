import type { WireComponentDef } from '../../shared/components'
import { DOOP_ATTR } from '../../shared/doopAttrs'
import type { Frame } from '../../shared/types'

/**
 * A component link, `/c/<canvasId>?component=<componentId>`: opens the canvas on that component's
 * main, its frame focused and its element picked. "Go to main component" on a component linked
 * from a workspace library opens it on the library canvas; comment webhooks name it too.
 */
export function componentLinkPath(canvasId: string, componentId: string): string {
  return `/c/${encodeURIComponent(canvasId)}?component=${encodeURIComponent(componentId)}`
}

/** The main a component link names on the open canvas: its frame, and its element's selector. */
export function componentMain(
  canvas: { frames: readonly Frame[]; components?: readonly Pick<WireComponentDef, 'id' | 'mainFrameId'>[] },
  componentId: string | null,
): { frame: Frame; selector: string } | undefined {
  if (!componentId) return undefined
  const def = canvas.components?.find((candidate) => candidate.id === componentId)
  const frame = def?.mainFrameId ? canvas.frames.find((candidate) => candidate.id === def.mainFrameId) : undefined
  return frame && def
    ? { frame, selector: `[${DOOP_ATTR.component}="${def.id.replace(/["\\]/g, '\\$&')}"]` }
    : undefined
}
