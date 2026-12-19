import { describe, expect, it, vi } from 'vitest'
import type { ElementComment, TaskFeedback } from '../shared/types.ts'
import { optionalJobWorkers } from '../shared/optionalExtensions.ts'
import type { CustomAgent } from '../shared/customAgents.ts'

/* the queue mirrors every claim into Postgres; only which items it claims
   matters here */
vi.mock('../server/db/persist.ts', () => ({
  readCanvas: async () => undefined,
  readTasks: async () => ({ tasks: [], feedback: [] }),
  saveTask: () => {},
  saveFeedback: () => {},
  saveComment: () => {},
  readComments: async () => [],
  hasOpenAgentComments: async () => false,
  saveActivity: () => {},
  saveDecision: () => {},
  saveProposal: () => {},
}))

const {
  AGENT_ROLES,
  DEFAULT_ROLE_NAME,
  asksResident,
  defaultRole,
  mentionedRoles,
  normalizePipeline,
  roleByAgentName,
  roleName,
  rosterWith,
  withoutMentions,
} = await import('../shared/agents.ts')
const {
  briefProblem,
  handleFor,
  isAgentHandle,
  parseBuiltInAgentPatch,
  parseCustomAgentInput,
  parseCustomAgentPatch,
  parseDefaultAgent,
} = await import('../shared/customAgents.ts')
const { normalizeSteps } = await import('../shared/automations.ts')
const actions = await import('../server/actions.ts')
const { systemFor } = await import('../server/resident.ts')

const seo: CustomAgent = {
  id: 'seo',
  name: 'SEO Reviewer',
  color: '#DB2777',
  blurb: 'Search copy',
  brief: 'You are the SEO reviewer. Check the headings.',
  custom: true,
  createdAt: 1,
}
const roster = rosterWith([seo])

const valid = {
  name: 'SEO Reviewer',
  handle: '@SEO',
  color: '#db2777',
  blurb: '  Titles,   headings ',
  brief: 'You are the SEO reviewer. Check the headings.',
  reviewer: true,
}

describe('parseCustomAgentInput', () => {
  it('normalises what the editor sends', () => {
    expect(parseCustomAgentInput(valid)).toEqual({
      ok: true,
      value: { ...valid, handle: 'seo', color: '#DB2777', blurb: 'Titles, headings', external: false },
    })
  })

  it('refuses handles and names the built-in team answers to', () => {
    for (const handle of ['doop', 'copy', 'uxlead', 'usability', 'a11y'])
      expect(parseCustomAgentInput({ ...valid, handle })).toMatchObject({ ok: false })
    expect(parseCustomAgentInput({ ...valid, name: 'copywriter' })).toMatchObject({ ok: false })
    for (const name of ['Storybook import', ...optionalJobWorkers])
      expect(parseCustomAgentInput({ ...valid, name: name.toLowerCase() })).toMatchObject({ ok: false })
  })

  it('refuses malformed fields', () => {
    expect(parseCustomAgentInput({ ...valid, handle: '9lives' })).toMatchObject({ ok: false })
    expect(parseCustomAgentInput({ ...valid, handle: 'seo-lead' })).toMatchObject({ ok: false })
    expect(parseCustomAgentInput({ ...valid, name: '@seo' })).toMatchObject({ ok: false })
    expect(parseCustomAgentInput({ ...valid, brief: 'too short' })).toMatchObject({ ok: false })
    expect(parseCustomAgentInput({ ...valid, blurb: '' })).toMatchObject({ ok: false })
    expect(parseCustomAgentInput({ ...valid, color: 'red' })).toMatchObject({ ok: false })
  })

  it('patches only what may change', () => {
    expect(parseCustomAgentPatch({ name: 'New', handle: 'new', blurb: 'B', reviewer: 1 })).toEqual({
      ok: true,
      value: { blurb: 'B', reviewer: false },
    })
  })

  it('suggests a handle from a name', () => {
    expect(handleFor('Revisão de SEO')).toBe('revisaodeseo')
    expect(handleFor('3D Artist')).toBe('dartist')
    expect(isAgentHandle(handleFor('Brand Voice'))).toBe(true)
  })
})

describe('a roster with custom agents', () => {
  it('routes @mentions of a custom handle, and only with that roster', () => {
    expect(mentionedRoles('@seo then @copy', roster).map((r) => r.id)).toEqual(['seo', 'copy'])
    expect(mentionedRoles('@seo then @copy', AGENT_ROLES).map((r) => r.id)).toEqual(['copy'])
    /* a custom agent answers to its handle, never its squashed name */
    expect(mentionedRoles('@SEOReviewer', roster)).toEqual([])
    expect(mentionedRoles('@seofix', roster)).toEqual([])
  })

  it('looks custom agents up by id and by name', () => {
    expect(roleByAgentName('seo reviewer', roster)?.id).toBe('seo')
    expect(roleName('seo', roster)).toBe('SEO Reviewer')
    expect(roleName('seo', AGENT_ROLES)).toBe(DEFAULT_ROLE_NAME)
    expect(normalizePipeline(['seo', 'gone', 'polish', 'seo'], roster)).toEqual(['seo', 'polish'])
    expect(normalizePipeline(['seo'], AGENT_ROLES)).toEqual(['doop'])
  })

  it('unlinks a custom mention in an agent’s own words', () => {
    expect(withoutMentions('asked @seo and @doop', roster)).toBe('asked seo and doop')
  })

  it('keeps a custom handle on an automation step for the canvas to judge', () => {
    const steps = normalizeSteps([
      { type: 'agent', title: 'Review', prompt: 'Check', roles: ['seo'], canvasId: 'c1' },
      { type: 'agent', title: 'Junk', prompt: 'Check', roles: ['Not A Handle!'], canvasId: 'c1' },
    ])
    expect(Array.isArray(steps) && steps.map((s) => s.type === 'agent' && s.roles)).toEqual([['seo'], ['doop']])
  })
})

describe('the resident prompt', () => {
  it('sets a custom agent’s instructions apart, under the shared rules', () => {
    const prompt = systemFor(seo, roster)
    expect(prompt).toContain('<role_instructions>\nYou are the SEO reviewer. Check the headings.\n</role_instructions>')
    expect(prompt).toContain('the rules above win')
  })

  it('sets a built-in agent’s rewritten instructions apart the same way', () => {
    const copywriter = AGENT_ROLES.find((r) => r.id === 'copy')!
    expect(systemFor(copywriter)).not.toContain('<role_instructions>')
    const rewritten = { ...copywriter, brief: 'Write like a bank: plain, exact.', briefByTeam: true }
    expect(systemFor(rewritten)).toContain(
      '<role_instructions>\nWrite like a bank: plain, exact.\n</role_instructions>',
    )
  })

  it('names the custom agents as colleagues to leave work to', () => {
    const copywriter = AGENT_ROLES.find((r) => r.id === 'copy')!
    expect(systemFor(copywriter, roster)).toContain('SEO Reviewer: search copy')
    expect(systemFor(copywriter)).not.toContain('SEO Reviewer')
  })
})

describe('work addressed to an agent the canvas no longer has', () => {
  const CANVAS = 'gone-canvas'
  const comment: ElementComment = {
    id: 'c1',
    canvasId: CANVAS,
    pageId: 'p1',
    x: 0,
    y: 0,
    snippet: '',
    from: 'Ana',
    fromUserId: 'u1',
    text: '@seo headings',
    at: 1,
    forAgent: true,
    targetAgent: 'SEO Reviewer',
  }
  const reply: TaskFeedback = {
    id: 'f1',
    taskId: 't1',
    canvasId: CANVAS,
    agentName: 'SEO Reviewer',
    targetAgent: 'SEO Reviewer',
    from: 'Ana',
    fromUserId: 'u1',
    text: 'again',
    at: 2,
  }

  it('goes to the default agent instead of waiting forever', async () => {
    actions.hydrateLogs({
      tasks: new Map(),
      feedback: new Map([[CANVAS, [{ ...reply }]]]),
      decisions: new Map(),
      proposals: new Map(),
    })
    actions.setComments(CANVAS, [{ ...comment }])
    expect(await actions.pendingWorkAgents(CANVAS)).toEqual([DEFAULT_ROLE_NAME])
    expect(actions.takeAgentCommentsFor(CANVAS, DEFAULT_ROLE_NAME).map((c) => c.id)).toEqual(['c1'])
    expect((await actions.takeFeedbackFor(CANVAS, { name: DEFAULT_ROLE_NAME })).map((f) => f.id)).toEqual(['f1'])
  })

  it('marks which claims were a resident run’s, so a restart fails only those', async () => {
    const open = (id: string): TaskFeedback => ({ ...reply, id, targetAgent: undefined, agentName: 'Claude' })
    actions.hydrateLogs({
      tasks: new Map(),
      feedback: new Map([[CANVAS, [open('outside')]]]),
      decisions: new Map(),
      proposals: new Map(),
    })
    /* an outside MCP agent named like a custom agent: not the resident */
    expect((await actions.takeFeedbackFor(CANVAS, { name: 'Claude' }))[0]).toMatchObject({
      claimedBy: 'Claude',
      claimedByResident: false,
    })
    actions.hydrateLogs({
      tasks: new Map(),
      feedback: new Map([[CANVAS, [open('resident')]]]),
      decisions: new Map(),
      proposals: new Map(),
    })
    expect((await actions.takeResidentFeedbackFor(CANVAS, 'Claude'))[0]).toMatchObject({ claimedByResident: true })
  })
})

describe('an external custom agent', () => {
  const builder: CustomAgent = {
    id: 'builder',
    name: 'Builder',
    color: '#475569',
    blurb: 'Builds it in the app',
    brief: '',
    external: true,
    custom: true,
    createdAt: 2,
  }
  const team = rosterWith([seo, builder])

  it('may go without instructions, and needs them once it is not external', () => {
    expect(parseCustomAgentInput({ ...valid, handle: 'builder', brief: '', external: true })).toMatchObject({
      ok: true,
      value: { brief: '', external: true },
    })
    expect(parseCustomAgentInput({ ...valid, brief: '' })).toMatchObject({ ok: false })
    /* whether it is external is fixed once it exists */
    expect(parseCustomAgentPatch({ external: false, brief: '' })).toEqual({ ok: true, value: { brief: '' } })
    expect(briefProblem({ brief: '', external: false })).toMatch(/describe what the agent does/)
    expect(briefProblem({ brief: '', external: true })).toBeNull()
  })

  it('is never a built-in agent', () => {
    expect(parseBuiltInAgentPatch('ux', { external: true })).toMatchObject({ ok: false })
    expect(parseBuiltInAgentPatch('doop', { disabled: true })).toEqual({ ok: true, value: { disabled: true } })
    /* a built-in agent runs in Doop, so it keeps instructions */
    expect(parseBuiltInAgentPatch('ux', { brief: '' })).toMatchObject({ ok: false })
  })

  it('answers mentions like any agent, but asking it costs Doop nothing', () => {
    expect(mentionedRoles('@builder ship it', team).map((r) => r.id)).toEqual(['builder'])
    expect(asksResident('@builder ship it', team)).toBe(false)
    expect(asksResident('@seo check it', team)).toBe(true)
    expect(asksResident('no one', team)).toBe(false)
  })

  it('never shows up as resident work', async () => {
    const CANVAS = 'external-canvas'
    actions.setComments(CANVAS, [
      {
        id: 'x1',
        canvasId: CANVAS,
        pageId: 'p1',
        x: 0,
        y: 0,
        snippet: '',
        from: 'Ana',
        fromUserId: 'u1',
        text: '@builder ship it',
        at: 1,
        forAgent: true,
        targetAgent: 'Builder',
      },
    ])
    const custom = await import('../server/customAgents.ts')
    const spy = vi.spyOn(custom, 'rosterFor').mockReturnValue(team)
    try {
      expect(await actions.pendingWorkAgents(CANVAS)).toEqual([])
      expect(actions.takeAgentCommentsFor(CANVAS, DEFAULT_ROLE_NAME)).toEqual([])
    } finally {
      spy.mockRestore()
    }
  })

  it('fails waiting work that would land on it, with a reason, instead of leaving it queued', async () => {
    const CANVAS = 'stuck-canvas'
    /* Builder is the default and the UX Lead is off */
    const picked = rosterWith([seo, { ...builder, isDefault: true }]).filter((role) => role.id !== 'ux')
    actions.hydrateLogs({
      tasks: new Map([
        [
          CANVAS,
          [
            {
              id: 'card-doop',
              agentName: '',
              color: '#000',
              status: 'Slack request',
              startedAt: 1,
              queuedBy: 'Slack',
              pipeline: ['ux'],
              stage: 0,
            },
            {
              id: 'card-seo',
              agentName: '',
              color: '#000',
              status: 'Headings',
              startedAt: 2,
              queuedBy: 'Ana',
              pipeline: ['seo'],
              stage: 0,
            },
          ],
        ],
      ]),
      feedback: new Map(),
      decisions: new Map(),
      proposals: new Map(),
    })
    const comment = (id: string, targetAgent: string): ElementComment => ({
      id,
      canvasId: CANVAS,
      pageId: 'p1',
      x: 0,
      y: 0,
      snippet: '',
      from: 'Ana',
      text: 'please',
      at: 1,
      forAgent: true,
      targetAgent,
    })
    actions.setComments(CANVAS, [
      comment('to-ux', 'UX Lead'),
      comment('to-builder', 'Builder'),
      comment('to-seo', 'SEO Reviewer'),
    ])
    const custom = await import('../server/customAgents.ts')
    const spy = vi.spyOn(custom, 'rosterFor').mockReturnValue(picked)
    try {
      const stuck = await actions.externalStuckWork(CANVAS)
      expect(stuck.cards.map((c) => c.id)).toEqual(['card-doop'])
      expect(stuck.cards[0]?.reason).toMatch(/Builder works outside Doop/)
      /* the mention of an agent now off falls to the external default: failed; Builder's own is handed over */
      expect(stuck.comments.map((c) => c.id)).toEqual(['to-ux'])
    } finally {
      spy.mockRestore()
    }
  })
})

describe('the default agent', () => {
  it('is Doop unless the team marked another', () => {
    expect(defaultRole(AGENT_ROLES).id).toBe('doop')
    const picked = rosterWith([{ ...seo, isDefault: true }])
    expect(defaultRole(picked).id).toBe('seo')
    /* work for an agent the roster lacks, and an empty pipeline, go to it */
    expect(roleName('gone', picked)).toBe('SEO Reviewer')
    expect(normalizePipeline([], picked)).toEqual(['seo'])
    /* a roster without Doop and without a pick still has someone */
    expect(defaultRole([seo]).id).toBe('doop')
  })

  it('is picked by id or handle', () => {
    expect(parseDefaultAgent({ agent: '@Builder' })).toEqual({ ok: true, value: 'builder' })
    expect(parseDefaultAgent({ agent: '' })).toMatchObject({ ok: false })
    expect(parseDefaultAgent(null)).toMatchObject({ ok: false })
  })
})
