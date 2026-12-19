// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AGENT_ROLES } from '../shared/agents'
const mocks = vi.hoisted(() => ({
  listBuiltInAgents: vi.fn(),
  listCustomAgents: vi.fn(),
  listSkills: vi.fn(),
  defaultAgent: vi.fn(),
  createCustomAgent: vi.fn(),
}))
vi.mock('../src/lib/api', () => ({ api: mocks, errorMessage: () => 'failed' }))
import { CustomAgents } from '../src/components/CustomAgents'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/**
 * The agent team card: the External switch on the form, and the default
 * agent, which is the one built-in whose switch cannot be turned off.
 */

const BUILDER = {
  id: 'builder',
  name: 'Builder',
  color: '#475569',
  blurb: 'Builds it in the app',
  brief: '',
  external: true,
  custom: true,
  createdAt: 1,
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  mocks.listBuiltInAgents.mockResolvedValue(AGENT_ROLES.map((role) => ({ ...role, enabled: true, edited: false })))
  mocks.listCustomAgents.mockResolvedValue([BUILDER])
  mocks.listSkills.mockResolvedValue([])
  mocks.defaultAgent.mockResolvedValue({ agent: 'doop' })
  mocks.createCustomAgent.mockReset().mockImplementation(async (input) => ({ ...input, id: input.handle }))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const toggleFor = (name: string) => host.querySelector<HTMLButtonElement>(`[aria-label="Use ${name}"]`)!

it('keeps the default agent’s switch on, and frees Doop’s once another agent is the default', async () => {
  await act(async () => root.render(<CustomAgents workspaceId="ws1" />))
  expect(toggleFor('Doop').disabled).toBe(true)
  expect(toggleFor('UX Lead').disabled).toBe(false)
  expect(host.textContent).toContain('External')

  mocks.defaultAgent.mockResolvedValue({ agent: 'builder' })
  act(() => root.unmount())
  root = createRoot(host)
  await act(async () => root.render(<CustomAgents workspaceId="ws1" />))
  expect(toggleFor('Doop').disabled).toBe(false)
  const remove = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Remove'))!
  expect(remove.disabled).toBe(true)
})

it('sends External from the form', async () => {
  await act(async () => root.render(<CustomAgents workspaceId="ws1" />))
  const add = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Add agent'))!
  await act(async () => add.click())
  const field = (id: string) => document.querySelector<HTMLInputElement>(`input[id$="-${id}"]`)!
  const set = async (el: HTMLInputElement, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  await set(field('name'), 'Runner')
  await set(field('blurb'), 'Runs it elsewhere')
  const external = document.querySelector<HTMLButtonElement>('button[id$="-external"]')!
  await act(async () => external.click())
  expect(document.body.textContent).toContain('External (handled outside Doop, via webhooks)')
  const submit = [...document.querySelectorAll<HTMLButtonElement>('button[type=submit]')].at(-1)!
  await act(async () => submit.click())
  expect(mocks.createCustomAgent).toHaveBeenCalledWith(
    expect.objectContaining({ name: 'Runner', handle: 'runner', external: true, brief: '' }),
    'ws1',
  )
})
