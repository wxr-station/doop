import { create, useStore as useDraftStore } from 'zustand'
import type { Frame } from '../../shared/types'
import { DEFAULT_FRAME_STATUSES, frameStatusOf, isSignOff, type FrameStatus } from '../../shared/frameStatuses'
import { api, errorMessage } from './api'
import { beginMutation } from './editorMutation'
import { editorSession, type EditorSession } from './editorSession'
import { isCanvasElement } from './drawing'
import { useStore, type State } from './store'
import { useFrameSaves } from './frameSaves'

/** The open canvas's frame statuses: its workspace's, or the defaults. */
export function useFrameStatuses(): readonly FrameStatus[] {
  return useStore((s) => s.canvas?.frameStatuses) ?? DEFAULT_FRAME_STATUSES
}

/** Frames whose status change is on its way, across every picker: a picker that closes or shows another frame
 *  meanwhile must not start a second change over the first. */
const useStatusSaves = create<{ saving: Record<string, true> }>(() => ({ saving: {} }))

/** The frames a status picked on `frame` goes to: the selection it is in, else it alone. Shapes drawn on the canvas
 *  are left out while the selection also holds frames, so an arrow between two screens is not signed off with them. */
export function statusFrames(s: Pick<State, 'canvas' | 'selectedIds'>, frame: Frame): Frame[] {
  const ids = s.selectedIds.includes(frame.id) ? s.selectedIds : [frame.id]
  const picked = s.canvas?.frames.filter((f) => ids.includes(f.id)) ?? []
  const screens = picked.length > 1 ? picked.filter((f) => !isCanvasElement(f.html)) : picked
  if (screens.length) return screens
  return picked.length ? picked : [frame]
}

function hasUnsavedHtml(drafts: ReturnType<EditorSession['htmlDrafts']['getState']>, id: string): boolean {
  return drafts[id]?.state === 'dirty'
}

/** What a status picker on `frame` shows for the frames it acts on (`statusFrames`): how many, the id of the status
 *  they all share, if they share one, whether any has changes unsaved, saving or streaming, which holds back a
 *  sign-off, and whether a status change of any is on its way. */
export function useStatusGroup(frame: Frame) {
  const statuses = useFrameStatuses()
  const key = useStore((s) =>
    statusFrames(s, frame)
      .map((f) => f.id)
      .join(' '),
  )
  const ids = key.split(' ')
  const pendingSave = useFrameSaves((s) => ids.some((id) => !!s.pending[id]))
  const unsaved = useDraftStore(editorSession().htmlDrafts, (drafts) => ids.some((id) => hasUnsavedHtml(drafts, id)))
  const streaming = useStore((s) => ids.some((id) => !!s.streams[id]))
  const saving = useStatusSaves((s) => ids.some((id) => !!s.saving[id]))
  const sharedId = useStore((s) => {
    const [first, ...others] = new Set(statusFrames(s, frame).map((f) => frameStatusOf(f.approval, statuses).id))
    return others.length ? undefined : first
  })
  return { count: ids.length, sharedId, awaitingChanges: pendingSave || unsaved || streaming, saving }
}

/** Move frames to a status. Waits for server confirmation: a sign-off must
 *  never appear to succeed offline, and a frame with changes still saving or
 *  streaming is never signed off. */
export function setFramesStatus(frames: Frame[], status: FrameStatus): Promise<void> {
  const mutation = beginMutation(frames[0]?.canvasId)
  markSaving(true)
  return mutation.track(saveBatch().finally(() => markSaving(false)))

  function markSaving(on: boolean) {
    useStatusSaves.setState(({ saving }) => {
      const next = { ...saving }
      for (const { id } of frames) {
        if (on) next[id] = true
        else delete next[id]
      }
      return { saving: next }
    })
  }

  async function saveBatch() {
    let saved = 0
    let failure: string | undefined
    for (const frame of frames) {
      if (!mutation.current()) return
      if (
        isSignOff(status.category) &&
        (useFrameSaves.getState().pending[frame.id] ||
          hasUnsavedHtml(editorSession().htmlDrafts.getState(), frame.id) ||
          useStore.getState().streams[frame.id])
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
