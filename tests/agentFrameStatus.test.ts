import { beforeEach, expect, it, vi } from 'vitest'

const runCanvasWrite = vi.hoisted(() => vi.fn())
vi.mock('../server/canvasWrites.ts', () => ({ runCanvasWrite }))

const { setStatusOfFrames } = await import('../server/agentFrameStatus.ts')
const { setActorCanvas } = await import('../server/actorCanvasRegistry.ts')

const write = {
  status: 'approved',
  user: { id: 'u', name: 'Ada' },
  actor: { name: 'Agent', kind: 'agent' as const, color: '#000' },
}

beforeEach(() => {
  runCanvasWrite.mockReset()
  runCanvasWrite.mockResolvedValueOnce({ ok: true, frame: { name: 'One' }, status: { name: 'Approved' } })
  runCanvasWrite.mockRejectedValueOnce(new Error('no answer'))
})

it('answers for the frames an actor committed before a write failed, and tries no more', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  setActorCanvas('on-actor', true)
  const outcome = await setStatusOfFrames('on-actor', ['one', 'two', 'three'], write, new Map())
  expect(outcome).toMatchObject({ ok: false, moved: 1, failed: 2 })
  expect(outcome.frames).toEqual([
    { frame_id: 'one', ok: true, name: 'One', status: 'Approved' },
    { frame_id: 'two', ok: false, error: expect.stringContaining('may or may not have landed') },
    { frame_id: 'three', ok: false, error: expect.stringContaining('not tried') },
  ])
  expect(runCanvasWrite).toHaveBeenCalledTimes(2)
})

it('lets a failed write undo the whole call where the server holds the canvas', async () => {
  await expect(setStatusOfFrames('in-memory', ['one', 'two'], write, new Map())).rejects.toThrow('no answer')
})
