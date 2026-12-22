// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AdminAgentFeedback, AdminAgentFeedbackPage } from '../src/lib/api'

const mocks = vi.hoisted(() => ({
  stats: vi.fn(),
  agentFeedback: vi.fn(),
  closeAgentFeedback: vi.fn(),
  reopenAgentFeedback: vi.fn(),
}))

vi.mock('../src/lib/navigate', () => ({ navigate: vi.fn() }))
/* the rail pulls in auth, workspaces and modals — none of it is under test */
vi.mock('../src/components/AppRail', () => ({
  AppRail: ({ children }: { children?: ReactNode }) => <aside>{children}</aside>,
  RailFooter: () => null,
  railLayout: '',
}))
vi.mock('../src/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/api')>()
  return {
    ...actual,
    adminApi: {
      ...actual.adminApi,
      ...mocks,
      canvases: () => Promise.resolve({ total: 0, canvases: [] }),
      users: () => Promise.resolve([]),
    },
  }
})

import { ApiError } from '../src/lib/api'
import { Admin } from '../src/pages/Admin'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let container: HTMLDivElement

function report(id: string, closed?: Partial<AdminAgentFeedback>): AdminAgentFeedback {
  return {
    id,
    at: 1,
    kind: 'issue',
    source: 'mcp',
    category: 'bug',
    message: `message ${id}`,
    tool: null,
    agentName: 'Tester',
    client: null,
    canvasId: null,
    userId: null,
    closedAt: null,
    closedReason: null,
    closedNote: null,
    closedBy: null,
    ...closed,
  }
}

const page = (reports: AdminAgentFeedback[], open: number, closed: number): AdminAgentFeedbackPage => ({
  reports,
  counts: { open: { issue: open, feedback: 0 }, closed: { issue: closed, feedback: 0 } },
  hasMore: false,
})

function button(label: string, scope: ParentNode = document.body): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)
  if (!found) throw new Error(`no button "${label}"`)
  return found
}
async function click(label: string, scope?: ParentNode) {
  await act(async () => button(label, scope).click())
}
const dialog = () => document.body.querySelector('[role="dialog"]')

beforeEach(async () => {
  for (const fn of Object.values(mocks)) fn.mockReset()
  mocks.stats.mockResolvedValue({ users: 1, canvases: 0, frames: 0, agentFeedback: 2 })
  mocks.closeAgentFeedback.mockResolvedValue({ ok: true })
  mocks.reopenAgentFeedback.mockResolvedValue({ ok: true })
  mocks.agentFeedback.mockImplementation(({ state }: { state: string }) =>
    Promise.resolve(
      state === 'open'
        ? page([report('one'), report('two')], 2, 1)
        : page(
            [
              report('done', {
                closedAt: 2,
                closedReason: 'not_a_bug',
                closedNote: 'works as described',
                closedBy: 'admin',
                closedByUser: { id: 'admin', name: 'Ada', email: 'ada@test.dev' },
              }),
            ],
            2,
            1,
          ),
    ),
  )
  history.replaceState(null, '', '/admin?pane=feedback')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(<Admin />))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  history.replaceState(null, '', '/')
})

it('starts on the open reports and closes one with a reason', async () => {
  expect(mocks.agentFeedback).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'open' }))
  expect(container.textContent).toContain('message one')

  await click('Close report')
  expect(button('Close report', dialog()!).disabled).toBe(true)
  await click('Fixed', dialog()!)
  await click('Close report', dialog()!)

  expect(mocks.closeAgentFeedback).toHaveBeenCalledExactlyOnceWith('one', { reason: 'fixed', note: undefined })
  expect(dialog()).toBeNull()
  expect(container.textContent).not.toContain('message one')
  expect(container.textContent).toContain('message two')
  button('Open · 1')
  button('Closed · 2')
  /* the rail's count is read again */
  expect(mocks.stats).toHaveBeenCalledTimes(2)
})

it('shows why a closed report was closed, and reopens it', async () => {
  await click('Closed · 1')
  expect(mocks.agentFeedback).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'closed' }))
  expect(container.textContent).toContain('Not a bug')
  expect(container.textContent).toContain('works as described')
  expect(container.textContent).toContain('closed by Ada')

  await click('Reopen')
  expect(mocks.reopenAgentFeedback).toHaveBeenCalledExactlyOnceWith('done', 2)
  expect(container.textContent).not.toContain('message done')
  expect(container.textContent).toContain('No closed reports here.')
  button('Open · 3')
})

it('says so and loads the list again when another admin closed the report first', async () => {
  mocks.closeAgentFeedback.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'already closed' })))
  await click('Close report')
  await click('Fixed', dialog()!)
  mocks.agentFeedback.mockResolvedValue(page([report('two')], 1, 2))
  await click('Close report', dialog()!)

  expect(dialog()?.textContent).toContain('already closed')
  expect(button('Close report', dialog()!).disabled).toBe(true)
  expect(container.textContent).not.toContain('message one')
})

it('starts the list over when the reload after a stale close failed', async () => {
  mocks.closeAgentFeedback.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'already closed' })))
  await click('Close report')
  await click('Fixed', dialog()!)
  mocks.agentFeedback.mockRejectedValueOnce(new Error('offline'))
  await click('Close report', dialog()!)
  await click('Cancel', dialog()!)

  mocks.agentFeedback.mockResolvedValue(page([report('two')], 1, 2))
  await click('Try again')
  expect(mocks.agentFeedback).toHaveBeenLastCalledWith(expect.objectContaining({ before: undefined }))
  expect(container.textContent).not.toContain('message one')
  expect(container.textContent).toContain('message two')
})

it('keeps the dialog open while its request runs', async () => {
  let answer = () => {}
  mocks.closeAgentFeedback.mockReturnValue(new Promise<void>((resolve) => (answer = resolve)))
  await click('Close report')
  await click('Fixed', dialog()!)
  await click('Close report', dialog()!)
  await act(async () => dialog()!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click())
  expect(dialog()).not.toBeNull()
  await act(async () => answer())
  expect(dialog()).toBeNull()
})

it('holds the filters while a report is reopened, and shows a newer closing instead of undoing it', async () => {
  await click('Closed · 1')
  let refuse = (_: Error) => {}
  mocks.reopenAgentFeedback.mockReturnValue(new Promise((_, reject) => (refuse = reject)))
  await click('Reopen')
  expect(button('Open · 2').disabled).toBe(true)
  expect(button('Issues · 1').disabled).toBe(true)

  mocks.agentFeedback.mockResolvedValue(page([report('done', { closedAt: 3, closedReason: 'fixed' })], 2, 1))
  await act(async () => refuse(new ApiError(409, JSON.stringify({ error: 'closed again since' }))))
  expect(button('Open · 2').disabled).toBe(false)
  expect(container.textContent).toContain('It was closed again since')
  expect(container.textContent).toContain('Fixed')
})
