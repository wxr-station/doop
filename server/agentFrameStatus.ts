import { runCanvasWrite, type AgentApprovalCommand } from './canvasWrites.ts'

/**
 * set_frame_approval on several frames of one canvas, for both agent surfaces: MCP (server/mcp/tools/frameLifecycle.ts)
 * and the Doop Agent (server/resident/toolHandlers.ts). Each surface decides who may set a status and which frames the
 * call reaches; the frames it refuses are answered for beside the ones that moved.
 */

export const NO_STATUS_TARGET = 'name the frame to move: frame_id for one, frame_ids for several'

/** What became of one frame of the call. */
type FrameOutcome =
  | { frame_id: string; ok: true; name: string; status: string }
  | { frame_id: string; ok: false; error: string }

/** The frames a call names, each once: frame_id first, then frame_ids as listed. */
export function statusTargets(input: { frame_id?: string; frame_ids?: string[] }): string[] {
  return [...new Set([...(input.frame_id ? [input.frame_id] : []), ...(input.frame_ids ?? [])])]
}

/** Move the frames one after another and say how each went. `refused`: why a frame is out of the call's reach. */
export async function setStatusOfFrames(
  canvasId: string,
  frameIds: readonly string[],
  write: Pick<AgentApprovalCommand, 'status' | 'user' | 'actor'>,
  refused: ReadonlyMap<string, string>,
): Promise<{ ok: boolean; moved: number; failed: number; frames: FrameOutcome[] }> {
  const frames: FrameOutcome[] = []
  for (const frameId of frameIds) frames.push(await moveOne(frameId))
  const moved = frames.filter((frame) => frame.ok).length
  return { ok: moved === frames.length, moved, failed: frames.length - moved, frames }

  async function moveOne(frameId: string): Promise<FrameOutcome> {
    const refusal = refused.get(frameId)
    if (refusal) return { frame_id: frameId, ok: false, error: refusal }
    const result = await runCanvasWrite(canvasId, { type: 'agent-approval', frameId, ...write })
    return result.ok
      ? { frame_id: frameId, ok: true, name: result.frame.name, status: result.status.name }
      : { frame_id: frameId, ok: false, error: result.error }
  }
}
