import type { Frame } from '../../shared/types'
import { DEFAULT_FRAME_STATUSES, frameStatusOf, isSignOff, type FrameStatus } from '../../shared/frameStatuses'
import { api, errorMessage } from './api'
import { beginMutation } from './editorMutation'
import { useStore } from './store'
import { useFrameSaves } from './frameSaves'

/** The open canvas's frame statuses: its workspace's, or the defaults. */
export function useFrameStatuses(): readonly FrameStatus[] {
  return useStore((s) => s.canvas?.frameStatuses) ?? DEFAULT_FRAME_STATUSES
}

/** What a status picker shows for the frames it acts on: the id of the status they all share, if they share one,
 *  and whether any still has changes saving or streaming, which holds back a sign-off. */
export function useStatusOfFrames(ids: readonly string[]): { sharedId: string | undefined; awaitingChanges: boolean } {
  const statuses = useFrameStatuses()
  const pendingSave = useFrameSaves((s) => ids.some((id) => !!s.pending[id]))
  const streaming = useStore((s) => ids.some((id) => !!s.streams[id]))
  const sharedId = useStore((s) => {
    const group = s.canvas?.frames.filter((f) => ids.includes(f.id)) ?? []
    const [first, ...others] = new Set(group.map((f) => frameStatusOf(f.approval, statuses).id))
    return others.length ? undefined : first
  })
  return { sharedId, awaitingChanges: pendingSave || streaming }
}

/** Move frames to a status. Waits for server confirmation: a sign-off must
 *  never appear to succeed offline, and a frame with changes still saving or
 *  streaming is never signed off. */
export function setFramesStatus(frames: Frame[], status: FrameStatus): Promise<void> {
  const mutation = beginMutation(frames[0]?.canvasId)
  return mutation.track(saveBatch())

  async function saveBatch() {
    let saved = 0
    let failure: string | undefined
    for (const frame of frames) {
      if (!mutation.current()) return
      if (
        isSignOff(status.category) &&
        (useFrameSaves.getState().pending[frame.id] || useStore.getState().streams[frame.id])
      ) {
        failure = 'Wait for changes to finish saving before approving.'
        continue
      }
      try {
        const updated = await api.setFrameStatus(frame.id, status.id, frame.updatedAt)
        if (!mutation.current()) return
        const current = useStore.getState().canvas?.frames.find((f) => f.id === frame.id)
        // A newer websocket update may arrive before this response. Keep it.
        if (current && current.updatedAt <= updated.updatedAt) {
          useStore.getState().patchFrameLocal(frame.id, {
            approval: updated.approval,
            updatedAt: updated.updatedAt,
            updatedBy: updated.updatedBy,
          })
        }
        saved++
      } catch (err) {
        failure = errorMessage(err, 'Couldn’t update the status. Please try again.')
      }
    }
    if (failure && mutation.current()) {
      const prefix = saved ? `${saved} of ${frames.length} screens updated. ` : ''
      useStore.getState().pushNotice(prefix + failure)
    }
  }
}
