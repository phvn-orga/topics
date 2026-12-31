import { expect, mock, test } from 'claude-code/testing'
import type { Plugin } from 'claude-code/testing'

import { HISTORY_KEEP, INSTRUCTION, KEEP_MS, TOOL as TRACK, TOPIC_KEEP, addReply, answersPrompt, applyTopics, entered, registerText, reminder, replyPrompt, settleReply, stateWord, topicFromSaved, waitFrom } from '../hooks/rules'
import { foldedSummary, topicLineText, topicSteps } from '../hooks/row'
import type { KeptAnswer, RefusedReply, Topic, TopicReply } from '../types'

const NOW = 1_800_000_000_000
const TOOL = 'mcp__topics__track_topics'

const topic = (label: string, over: Partial<Topic> = {}): Topic => ({
  label,
  state: 'active',
  history: ['the plan is written'],
  next: ['build it'],
  model: 'opus',
  effort: 'high',
  answers: [],
  updatedAt: NOW - 60_000,
  ...over,
})
const sent = (label: string, over: Record<string, unknown> = {}) => ({ label, state: 'active', done: ['some'], next: ['more'], model: 'sonnet', effort: 'medium', ...over })

// ---- The rules ----

test('the tool replaces a topic by its label, adds a new one last and keeps the others', () => {
  const prev = [topic('design'), topic('lookup', { state: 'done', next: [] })]
  const r = applyTopics(prev, { topics: [sent('design', { state: 'waiting', waitingOn: 'CI', done: ['tests pass', 'PR opened'], next: ['merge the PR'], model: 'haiku', effort: 'low' }), sent('bug')] }, NOW)
  if ('error' in r) throw new Error(r.error)
  expect(r.topics.map(t => t.label)).toEqual(['design', 'lookup', 'bug'])
  // The steps done add to the topic's history; what remains replaces the list.
  expect(r.topics[0]).toEqual({ label: 'design', state: 'waiting', history: ['the plan is written', 'tests pass', 'PR opened'], next: ['merge the PR'], model: 'haiku', effort: 'low', waitingOn: 'CI', answers: [], updatedAt: NOW })
})

test('the tool refuses what does not read, saying what, and saves nothing', () => {
  const prev = [topic('design')]
  const r = applyTopics(prev, { topics: [sent('ok'), sent('bad', { model: 'gpt', effort: 'extreme' })] }, NOW)
  expect('error' in r && r.error).toContain('Topic 2 "bad": missing or invalid model (one of haiku, sonnet, opus, fable), effort')
  expect('error' in applyTopics(prev, { topics: [] }, NOW)).toBe(true)
})

test('a done topic keeps what was done and loses what remained; the oldest done go first past the limit', () => {
  const r = applyTopics([], { topics: [sent('design', { state: 'done', next: ['nothing'] })] }, NOW)
  if ('error' in r) throw new Error(r.error)
  expect(r.topics[0]).toMatchObject({ state: 'done', history: ['some'], next: [] })
  const full = [topic('open'), ...Array.from({ length: TOPIC_KEEP - 1 }, (_, i) => topic(`d${i}`, { state: 'done' }))]
  const more = applyTopics(full, { topics: [sent('new')] }, NOW)
  if ('error' in more) throw new Error(more.error)
  expect(more.topics).toHaveLength(TOPIC_KEEP)
  expect(more.topics.map(t => t.label)).toContain('open')
  expect(more.topics.map(t => t.label)).not.toContain('d0')
})

test('a topic keeps its latest steps done, up to the limit', () => {
  const long = topic('design', { history: Array.from({ length: HISTORY_KEEP }, (_, i) => `step ${i}`) })
  const r = applyTopics([long], { topics: [sent('design', { done: ['last'] })] }, NOW)
  if ('error' in r) throw new Error(r.error)
  expect(r.topics[0]?.history).toHaveLength(HISTORY_KEEP)
  expect(r.topics[0]?.history.at(-1)).toBe('last')
  expect(r.topics[0]?.history[0]).toBe('step 1')
})

test('a topic sent with remove leaves the register; an unknown one is refused', () => {
  const r = applyTopics([topic('design'), topic('fake')], { topics: [{ label: 'fake', remove: true }] }, NOW)
  if ('error' in r) throw new Error(r.error)
  expect(r.topics.map(t => t.label)).toEqual(['design'])
  expect('error' in applyTopics([topic('design')], { topics: [{ label: 'nope', remove: true }] }, NOW)).toBe(true)
})

test('a saved topic reads back, and what does not read as one is dropped', () => {
  expect(topicFromSaved(topic('design'))).toEqual(topic('design'))
  expect(topicFromSaved({ label: 'x', state: 'active', history: [], next: [], model: 'gpt', effort: 'high', updatedAt: 1 })).toBeNull()
  expect(topicFromSaved('design')).toBeNull()
})

const ASK = { step: 'Choose the cache', question: 'Redis or in memory?' }
const applied = (over: Record<string, unknown>) => {
  const r = applyTopics([], { topics: [sent('design', over)] }, NOW)
  if ('error' in r) throw new Error(r.error)
  return r.topics[0]
}

test('the steps that wait for the person are kept apart from next, in any open state, and go once done or no longer sent', () => {
  for (const state of ['active', 'awaiting', 'waiting']) expect(applied({ state, asks: [ASK] })).toMatchObject({ asks: [ASK], next: ['more'] })
  expect(applied({ state: 'done', asks: [ASK] })).not.toHaveProperty('asks')
  const r = applyTopics([topic('design', { asks: [ASK] })], { topics: [sent('design')] }, NOW)
  expect('topics' in r && r.topics[0]).not.toHaveProperty('asks')
  expect(applied({ asks: null })).not.toHaveProperty('asks')
})

test('an ask without its step or its question is refused, so that the question is not lost', () => {
  for (const asks of [[{ step: 'Choose' }], [{ step: ' ', question: 'Which?' }], ['Which?'], 'Which?']) {
    const r = applyTopics([], { topics: [sent('design', { asks })] }, NOW)
    expect('error' in r && r.error).toContain('asks (a list of { step, question })')
  }
})

test('a wait is kept by kind on a waiting topic alone', () => {
  const wait = { kind: 'ci', repo: 'acme/shop', pr: 58 }
  expect(applied({ state: 'waiting', waitingOn: 'CI', wait })).toMatchObject({ waitingOn: 'CI', wait })
  expect(applied({ state: 'active', wait })).not.toHaveProperty('wait')
  for (const w of [{ kind: 'review', repo: 'acme/shop.js', pr: 1 }, { kind: 'agents' }, { kind: 'run', url: 'https://ci.example/run/1' }, { kind: 'other' }] as const) expect(waitFrom(w)).toEqual(w)
  expect(waitFrom({ kind: 'agents', repo: 'acme/shop' })).toEqual({ kind: 'agents' })
})

test('a wait on an approval names its request, and says so when no words do', () => {
  const wait = { kind: 'approval', request: 2 } as const
  expect(applied({ state: 'waiting', wait })).toMatchObject({ wait })
  for (const w of [{ kind: 'approval' }, { kind: 'approval', request: 0 }, { kind: 'approval', request: '2' }]) expect(waitFrom(w)).toBeNull()
  expect(stateWord(topic('design', { state: 'waiting', wait }))).toBe('waiting on approval 2')
  expect(stateWord(topic('design', { state: 'waiting', waitingOn: 'the release', wait }))).toBe('waiting on the release')
})

test('a malformed wait is dropped, the words kept and the call taken', () => {
  const bad = [null, 'CI', { kind: 'nope' }, { kind: 'ci' }, { kind: 'ci', repo: 'shop', pr: 58 }, { kind: 'review', repo: 'acme/shop', pr: '58' }, { kind: 'ci', repo: 'acme/shop', pr: 0 }, { kind: 'run' }, { kind: 'run', url: 'javascript:alert(1)' }]
  for (const wait of bad) {
    const t = applied({ state: 'waiting', waitingOn: 'CI', wait })
    expect(t?.waitingOn).toBe('CI')
    expect(t).not.toHaveProperty('wait')
  }
})

test('asks and wait read back from a saved register, and what does not read of them is dropped alone', () => {
  const full = topic('design', { state: 'waiting', waitingOn: 'CI', asks: [ASK], wait: { kind: 'agents' } })
  expect(topicFromSaved(JSON.parse(JSON.stringify(full)))).toEqual(full)
  expect(topicFromSaved({ ...topic('design'), asks: [ASK, { step: 'x' }], wait: 'CI' })).toEqual(topic('design', { asks: [ASK] }))
})

test('the steps that wait for the person show first, with their question; the lines name them', () => {
  const t = topic('design', { asks: [ASK, { step: 'Set the retention', question: 'How many days?' }] })
  expect(topicSteps(t).map(x => [x.mark, x.text, x.question])).toEqual([
    ['◇', 'Choose the cache', 'Redis or in memory?'],
    ['◇', 'Set the retention', 'How many days?'],
    ['◼', 'build it', undefined],
    ['✔', 'the plan is written', undefined],
  ])
  expect(foldedSummary(t)).toBe('for you: Choose the cache (+1) · next: build it · 1 done')
  expect(registerText([t])).toContain('◇ Choose the cache\n    Redis or in memory?')
})

test('a topic that asks something reads as awaiting the person in any open state, and still says what it waits on', () => {
  const asking = (over: Partial<Topic>) => topic('design', { asks: [ASK], ...over })
  const lines = (t: Topic) => [stateWord(t), topicLineText([t])?.rest, topicLineText([t])?.mark, registerText([t]).split('\n')[0]]
  for (const state of ['active', 'awaiting'] as const) {
    expect(lines(asking({ state }))).toEqual(['awaiting you', ' · awaiting you: Choose the cache', '◇', 'design · awaiting you · opus high'])
  }
  expect(lines(asking({ state: 'waiting', waitingOn: 'CI' }))).toEqual(['awaiting you · waiting on CI', ' · awaiting you: Choose the cache · waiting on CI', '◇', 'design · awaiting you · waiting on CI · opus high'])
  // The agent said that it waits, not on what.
  expect(stateWord(asking({ state: 'waiting' }))).toBe('awaiting you · waiting')
  // Without a question the state is the agent's own.
  expect([stateWord(topic('design')), stateWord(topic('design', { state: 'awaiting' })), stateWord(topic('design', { state: 'waiting', waitingOn: 'CI' }))]).toEqual(['active', 'awaiting you', 'waiting on CI'])
  // Replied to, the wait outside goes on.
  expect(stateWord(asking({ state: 'waiting', waitingOn: 'CI', replies: [{ text: 'Redis', at: NOW, readAt: null }] }))).toBe('answered · waiting on CI')
})

test('a topic reads as a task list: the step under way, what remains, then its history ticked', () => {
  const steps = topicSteps(topic('design', { history: ['plan written'], next: ['build it', 'test it'] }))
  expect(steps.map(x => `${x.mark} ${x.text}`)).toEqual(['◼ build it', '◻ test it', '✔ plan written'])
  expect(topicSteps(topic('design', { state: 'awaiting', history: [], next: ['choose'] }))[0]?.mark).toBe('◻')
})

test('the closed line names the topic last changed, what remains of it and how many others are open', () => {
  const line = topicLineText([topic('design', { updatedAt: NOW - 1000 }), topic('PR #58', { state: 'waiting', waitingOn: 'CI', next: ['merge it'], updatedAt: NOW }), topic('old', { state: 'done' })])
  expect(`${line?.label}${line?.rest}`).toBe('PR #58 · waiting on CI: merge it · +1 open')
  expect(topicLineText([])).toBeNull()
})

test('a reply names the topic it answers', () => {
  expect(replyPrompt('Cache layer design', '  take option B \n')).toBe('Reply about the topic "Cache layer design":\n\ntake option B')
})

// ---- The hooks ----

// Stands for the engine beneath the mod: the session's id, the main thread's
// next request as `count` messages, a store in memory, the bottoms of the
// events the tests raise, and the prompts the mod sends.
const engine = (on: any, opts: { store?: Record<string, unknown> } = {}) => {
  // `rows`: the conversation's rows, each uuid led by `era`, which a compaction or another conversation changes.
  // `refuse`: what the engine beneath, or a hook there, does with the next prompts; `hold`: the running turn a mod's prompt waits on; `box`: the prompt box's draft.
  const at = { id: 's1', count: 0, rows: 1, era: 'e0', register: [] as Topic[], refusedReply: undefined as RefusedReply | null | undefined, refuse: null as ((text: string) => { drop: string }) | null, hold: null as Promise<void> | null, box: '' }
  const logged: string[] = []
  const submitted: { text: string; asUser?: boolean }[] = []
  const store: Record<string, unknown> = { ...opts.store }
  const session = mock.session(on)
  on('store.get', (_: any, e: any) => ({ value: store[e.key] }) as any)
  on('store.set', (_: any, e: any) => ((store[e.key] = e.value), { value: undefined }) as any)
  on('store.keys', () => ({ value: Object.keys(store) }) as any)
  on('store.delete', (_: any, e: any) => (delete store[e.key], { value: undefined }) as any)
  // What the mod publishes, as another mod reads it.
  on('state.set', { plugin: 'topics', key: 'register' }, (_: any, e: any, next: any) => ((at.register = e.value), next(e)))
  on('state.set', { plugin: 'topics', key: 'refusedReply' }, (_: any, e: any, next: any) => ((at.refusedReply = e.value), next(e)))
  on('ui.log', (_: any, e: any) => (logged.push(e.text), { value: undefined }) as any)
  on('prompt.read', () => ({ value: { text: at.box, cursor: 0 } }) as any)
  const clock = mock.clock(on, { now: NOW })
  on('session.id', () => ({ value: at.id }) as any)
  // The conversation's rows: a ranged read gives each its uuid; reading on from a row gone is refused.
  on('session.messages', (_: any, e: any) => {
    if (e.as === 'api') return { value: Array.from({ length: at.count }, () => ({ role: 'user', content: [{ type: 'text', text: 'x' }] })) } as any
    if (e.after !== undefined) return (e.after.startsWith(`${at.era}-`) ? { value: [] } : { value: { deny: 'no such row' } }) as any
    const n = Math.min(e.last ?? 4096, 4096, at.rows)
    return { value: Array.from({ length: n }, (_, i) => ({ role: 'user', text: 'x', toolUses: [], uuid: `${at.era}-r${at.rows - n + i}` })) } as any
  })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.compact', (_: any, e: any) => ({ messages: e.messages }) as any)
  on('command.register', (_: any, e: any) => ({ value: { command: e.name } }) as any)
  on('tool.register', (_: any, e: any) => ({ value: { tool: `mcp__topics__${e.name}` } }) as any)
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('prompt.submit', async (_: any, e: any) => (e.origin?.kind !== 'composer' && (await at.hold), at.refuse?.(e.text)) ?? (submitted.push({ text: e.text, asUser: e.origin?.asUser }), { text: e.text }))
  on('ui.focus', () => ({}) as any)
  // The rows the mod told the main thread, as text.
  const told = () => session.appended().map(r => (r.message.content[0] as unknown as { text: string }).text)
  // A compaction: its summary is the conversation's first message now.
  let compactions = 0
  const compact = () => {
    compactions += 1
    at.era = `summary-${compactions}`
    at.rows = 1
  }
  return { at, clock, logged, submitted, told, store, compact }
}

const start = ($: any) => $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true } as any)
const prompt = ($: any, text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false } as any)
const track = ($: any, topics: object[], agentId?: string) => $.tool.call({ tool: TOOL, topics, ...(agentId ? { agentId } : {}) } as any)
// A turn starting, the main thread's or a subagent's.
const turn = ($: any, agentId?: string) => $.turn.start({ text: 'go', turnId: 't1', ...(agentId ? { agentId } : {}) } as any)
// A compaction's transcript: it leaves one message at least.
const COMPACTED = [{ role: 'user', text: 'summary', toolUses: [] }]

test('the main thread saves its topics through the tool, and a subagent is refused', async ($, on) => {
  const { at } = engine(on)
  await start($)
  const r: any = await track($, [sent('design', { state: 'done' })])
  expect(JSON.stringify(r)).toContain('Topics saved. No topic is open.')
  expect(at.register).toMatchObject([{ label: 'design', state: 'done', updatedAt: NOW }])
  const refused: any = await track($, [sent('x')], 'a1')
  expect(JSON.stringify(refused)).toContain('subagent')
  expect(at.register).toHaveLength(1)
})

test("the tool's answer names the open topics exactly", async ($, on) => {
  engine(on)
  await start($)
  const r: any = await track($, [sent('Cache layer design', { state: 'awaiting' })])
  expect(JSON.stringify(r)).toContain('Open topics (reuse these labels exactly): \\"Cache layer design\\" (awaiting).')
})

test('the main thread is told once to keep its topics, at its first prompt', async ($, on) => {
  const { told } = engine(on)
  await start($)
  expect(told()).toEqual([])
  await prompt($, 'start the design')
  await $.turn.start({ text: 'start the design', turnId: 't1' } as any)
  await prompt($, 'go on')
  expect(told()).toEqual([INSTRUCTION])
})

test('the register is saved under the conversation it belongs to', async ($, on) => {
  const { store } = engine(on)
  await start($)
  await track($, [sent('Cache layer design')])
  expect(store['register:s1']).toMatchObject({ topics: [{ label: 'Cache layer design' }], at: NOW })
})

// session.load answers an id only core mints: the kit cannot raise it, so its rule is checked alone.
test('a load of an id resumes, of rows (a branch, or a rewind with its id) continues, of none clears', () => {
  expect(entered({ id: 's1' })).toBe('resumed')
  expect(entered({ id: 's1', messages: [{}] })).toBe('continued')
  expect(entered({ messages: [{}] })).toBe('continued')
  expect(entered({ messages: [] })).toBe('new')
  expect(entered({})).toBe('new')
})

test('a process started on a conversation with rows finds its saved register and tells the instruction again', async ($, on) => {
  const { at, told } = engine(on, { store: { 'register:s1': { topics: [topic('design')], at: NOW } } })
  at.count = 12
  await start($)
  expect(at.register.map(t => t.label)).toEqual(['design'])
  await prompt($, 'go on')
  expect(told()).toHaveLength(1)
  expect(told()[0]).toContain('resumed')
})

test('registers untouched for 30 days are purged at the start', async ($, on) => {
  const { store } = engine(on, { store: { 'register:old': { topics: [], at: NOW - KEEP_MS - 1 }, 'register:recent': { topics: [], at: NOW - 1000 }, other: 1 } })
  await start($)
  expect(Object.keys(store).sort()).toEqual(['other', 'register:recent'])
})

const turnEnd = ($: any, agentId?: string) => $.turn.complete({ turnId: 't1', answer: 'done', ...(agentId ? { agentId } : {}) } as any)

test('after a compaction event the instruction is told again once, and the history comparison does not tell it a second time', async ($, on) => {
  const { told, compact } = engine(on)
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }) as any)
  await start($)
  await prompt($, 'start')
  await track($, [sent('design')])
  expect(told()).toEqual([INSTRUCTION])
  // A subagent's and a precomputed compaction are none of the main thread's.
  await $.session.compact({ trigger: 'precompute', messages: COMPACTED } as any)
  await $.session.compact({ trigger: 'auto', agentId: 'a1', messages: COMPACTED } as any)
  await turn($)
  expect(told()).toHaveLength(1)
  await $.session.compact({ trigger: 'auto', messages: COMPACTED } as any)
  compact()
  await turn($)
  expect(told()).toHaveLength(2)
  expect(told()[1]).toContain('The conversation was just compacted or rewound.')
  expect(told()[1]).toContain('"design" (active)')
  await turnEnd($)
  await prompt($, 'go on')
  expect(told()).toHaveLength(2)
})

test('without the event, the first message gone under the same id tells the instruction again once, at the end of the turn compacted', async ($, on) => {
  const { told, compact } = engine(on)
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }) as any)
  await start($)
  await prompt($, 'start')
  await track($, [sent('design')])
  compact()
  // A subagent's turn compares nothing.
  await turnEnd($, 'a1')
  expect(told()).toHaveLength(1)
  await turnEnd($)
  expect(told()).toHaveLength(2)
  expect(told()[1]).toContain('compacted')
  expect(told()[1]).toContain('"design" (active)')
  await prompt($, 'more')
  await turnEnd($)
  expect(told()).toHaveLength(2)
})

test('without the event, a compaction between turns is caught at the next prompt', async ($, on) => {
  const { told, compact } = engine(on)
  await start($)
  await prompt($, 'start')
  compact()
  await prompt($, 'go on')
  expect(told()).toHaveLength(2)
  expect(told()[1]).toContain('compacted')
})

test('another session id with another first message is another conversation, not a compaction', async ($, on) => {
  const { at, told } = engine(on)
  await start($)
  await prompt($, 'start')
  await track($, [sent('design')])
  // A /clear: another id, another first message.
  at.id = 's2'
  at.era = 'e-s2'
  await prompt($, 'something else')
  expect(told()).toEqual([INSTRUCTION, INSTRUCTION])
  expect(at.register).toEqual([])
})

test('a conversation longer than the 4096 rows a read returns is not taken for compacted', async ($, on) => {
  const { at, told } = engine(on)
  at.rows = 5000
  await start($)
  await prompt($, 'start')
  at.rows = 5003
  await prompt($, 'go on')
  at.rows = 5010
  await prompt($, 'more')
  expect(told().filter(t => t.includes('compacted'))).toEqual([])
})

test('a conversation never told is told the instruction itself, not a recovery', async ($, on) => {
  const { at, told } = engine(on)
  await start($)
  at.count = 40
  await prompt($, 'start')
  expect(told()).toEqual([INSTRUCTION])
})

test('two tool calls at once leave both topics in the store', async ($, on) => {
  const { store } = engine(on)
  await start($)
  await Promise.all([track($, [sent('a')]), track($, [sent('b')])])
  expect(((store['register:s1'] as any).topics as Topic[]).map(t => t.label).sort()).toEqual(['a', 'b'])
})

test('/topics prints the register', async ($, on) => {
  const { at } = engine(on)
  await start($)
  const empty: any = await $.command.run({ command: 'topics', args: '' } as any)
  expect(empty).toMatchObject({ text: 'No topic recorded yet in this conversation.', isTextDisplayOnly: true })
  await track($, [sent('design', { done: ['plan'], next: ['build', 'test'] })])
  const r: any = await $.command.run({ command: 'topics', args: '' } as any)
  expect(r.text).toBe(registerText(at.register))
  expect(r.text).toContain('design · active · sonnet medium')
  expect(r.text).toContain('◼ build')
})

// ---- The band row ----

const ROW = {
  plugin: 'topics',
  component: 'AbovePrompt',
  surface: 'terminal',
  requestId: 'band',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 100, scroll: { offset: 0, bodyRows: 19 }, view: {} },
} as any

const seed = async ($: any) => {
  await track($, [sent('design', { done: ['plan written'], next: ['build it'] })])
  await track($, [sent('finished-topic', { state: 'done', done: ['a', 'b'], next: [] })])
  await track($, [sent('PR #58', { state: 'waiting', waitingOn: 'CI', done: [], next: ['merge it'], model: 'haiku', effort: 'low' })])
}

test('with no topic the row draws nothing of its own', async ($, on) => {
  engine(on)
  await start($)
  const b = await $.ui.mount(ROW)
  expect(await b.find({ type: 'Button' } as any)).toBeUndefined()
  await b.unmount()
})

test('closed, the row shows the topic last changed; opened, the list, open topics first, done ones folded', async ($, on) => {
  engine(on)
  await start($)
  await seed($)
  const b = await $.ui.mount(ROW)
  expect((await b.find({ type: 'Button', key: 'topics-open' } as any))?.text).toContain('PR #58 · waiting on CI: merge it · +1 open')
  await b.press({ key: 'topics-open' } as any)
  const text = JSON.stringify(await b.drawn())
  expect(text).toContain('merge it')
  expect(text).toContain('plan written')
  expect(text).toContain('Haiku · low')
  expect(text.indexOf('design')).toBeLessThan(text.indexOf('finished-topic'))
  // Folded, the done topic shows its count, not its steps.
  expect(text).toContain('done · 2 done')
  expect(text).not.toContain('"a"')
  // A done topic takes no reply.
  expect(await b.find({ type: 'Button', key: 'topic-reply-finished-topic' } as any)).toBeUndefined()
  await b.press({ key: 'topic-fold-finished-topic' } as any)
  await b.press({ key: 'topic-fold-design' } as any)
  const after = JSON.stringify(await b.drawn())
  expect(after).toContain('"a"')
  expect(after).not.toContain('plan written')
  await b.press({ key: 'topics-close' } as any)
  expect(await b.find({ type: 'Button', key: 'topics-open' } as any)).toBeDefined()
  await b.unmount()
})

test('a list taller than the band is drawn whole, for the engine to scroll', async ($, on) => {
  engine(on)
  await start($)
  for (let i = 0; i < 6; i++) await track($, [sent(`topic-${i}`, { done: [], next: Array.from({ length: 6 }, (_, j) => `step ${i}.${j}`) })])
  const b = await $.ui.mount({ ...ROW, props: { ...ROW.props, maxRows: 8, scroll: { offset: 0, bodyRows: 7 } } })
  await b.press({ key: 'topics-open' } as any)
  const text = JSON.stringify(await b.drawn())
  expect(text).toContain('step 0.0')
  expect(text).toContain('step 5.5')
  await b.unmount()
})

test('a reply goes out as the person\'s prompt naming the topic, and the input closes', async ($, on) => {
  const { at, submitted } = engine(on)
  await start($)
  await seed($)
  const b = await $.ui.mount(ROW)
  await b.press({ key: 'topics-open' } as any)
  expect(await b.find({ type: 'Input' } as any)).toBeUndefined()
  await b.press({ key: 'topic-reply-design' } as any)
  expect(await b.find({ type: 'Input', key: 'topic-reply-input' } as any)).toBeDefined()
  await b.input({ key: 'topic-reply-input', text: 'take option B' } as any)
  expect(submitted).toEqual([{ text: replyPrompt('design', 'take option B'), asUser: true }])
  expect(await b.find({ type: 'Input' } as any)).toBeUndefined()
  // The mod changes nothing of the topic itself.
  expect(at.register.find(t => t.label === 'design')?.state).toBe('active')
  await b.unmount()
})

test('an ask and its question are drawn in the open list, on a topic that waits on something else', async ($, on) => {
  engine(on)
  await start($)
  await track($, [sent('design', { state: 'waiting', waitingOn: 'CI', asks: [ASK] })])
  const b = await $.ui.mount(ROW)
  await b.press({ key: 'topics-open' } as any)
  const text = JSON.stringify(await b.drawn())
  expect(text).toContain('Choose the cache')
  expect(text).toContain('Redis or in memory?')
  expect(text).toContain('awaiting you · waiting on CI')
  await b.unmount()
})

// Another mod, which replies to a topic through the noun.
const caller: Plugin = {
  name: 'caller',
  register: on => {
    on('command.run', { command: 'reply' }, async ($, e) => ({ text: String(await $.topics.reply(JSON.parse(e.args))) }))
  },
}

test("$.topics.reply sends the band's prompt, and nothing for a topic that is not open or a blank text", { plugins: [caller] }, async ($, on) => {
  const { clock, submitted } = engine(on)
  await start($)
  await seed($)
  const reply = async (topic: string, text: string) => (await $.command.run({ command: 'reply', args: JSON.stringify({ topic, text }) } as any)).text
  expect(await reply('nope', 'go')).toBe('false')
  expect(await reply('finished-topic', 'go')).toBe('false')
  expect(await reply('design', '  ')).toBe('false')
  await clock.advance(1)
  expect(submitted).toEqual([])
  // Answered before the prompt goes, which the command's own hook would hold back.
  expect(await reply('design', 'take option B')).toBe('true')
  await clock.advance(1)
  expect(submitted).toEqual([{ text: replyPrompt('design', 'take option B'), asUser: true }])
})

const replyThroughNoun = async ($: any, clock: any, topic: string, text: string) => {
  const r = await $.command.run({ command: 'reply', args: JSON.stringify({ topic, text }) } as any)
  await clock.advance(1)
  return r.text
}

test('a reply through the noun that is refused is told with its text, and published until a later one to that topic goes', { plugins: [caller] }, async ($, on) => {
  const { at, clock, logged, submitted } = engine(on)
  await start($)
  await track($, [sent('design'), sent('release')])
  at.refuse = () => ({ drop: 'a Stop stands' })
  // It answers before the prompt goes, so the refusal comes through the state.
  expect(await replyThroughNoun($, clock, 'design', ' take option B ')).toBe('true')
  expect(at.refusedReply).toEqual({ at: NOW, topic: 'design', text: 'take option B', reason: 'a Stop stands' })
  expect(logged).toEqual(['topics: the reply to "design" was not sent (a Stop stands): take option B'])
  at.refuse = null
  await prompt($, 'something else')
  await replyThroughNoun($, clock, 'release', 'go')
  expect(at.refusedReply?.topic).toBe('design')
  await replyThroughNoun($, clock, 'design', 'take option B')
  expect(at.refusedReply).toBeNull()
  expect(submitted.at(-1)?.text).toBe(replyPrompt('design', 'take option B'))
  expect(logged).toHaveLength(1)
})

test('a reply from the band is told the same when refused, or when sending it throws', async ($, on) => {
  const { at, logged } = engine(on)
  await start($)
  await seed($)
  const b = await $.ui.mount(ROW)
  await b.press({ key: 'topics-open' } as any)
  const reply = async (text: string) => {
    await b.press({ key: 'topic-reply-design' } as any)
    await b.input({ key: 'topic-reply-input', text } as any)
  }
  at.refuse = () => ({ drop: 'a Stop stands' })
  await reply('take option B')
  expect(at.refusedReply).toMatchObject({ topic: 'design', text: 'take option B', reason: 'a Stop stands' })
  at.refuse = () => {
    throw new Error('no session')
  }
  await reply('take option C')
  expect(at.refusedReply).toMatchObject({ topic: 'design', text: 'take option C' })
  expect(at.refusedReply?.reason).not.toBe('')
  expect(logged).toHaveLength(2)
  expect(logged[1]).toContain('take option C')
  await b.unmount()
})

test('a refused reply that the refusing mod gave back is published, not told again; sent from the box, it is settled', { plugins: [caller] }, async ($, on) => {
  const { at, clock, logged } = engine(on)
  await start($)
  await seed($)
  // As coach does: the text goes after the draft in the prompt box.
  at.refuse = text => ((at.box = `a draft\n${text}`), { drop: 'coach: a task is due.' })
  await replyThroughNoun($, clock, 'design', 'take option B')
  expect(at.refusedReply).toMatchObject({ topic: 'design', reason: 'coach: a task is due.' })
  // Sent and refused again, it still waits.
  await prompt($, at.box)
  expect(at.refusedReply).not.toBeNull()
  at.refuse = null
  await prompt($, at.box)
  expect(at.refusedReply).toBeNull()
  // Or, where no box takes it, the reason carries it.
  at.box = ''
  at.refuse = text => ({ drop: `coach: a task is due. Not sent: ${text}` })
  await replyThroughNoun($, clock, 'design', 'take option C')
  expect(at.refusedReply).toMatchObject({ text: 'take option C' })
  expect(logged).toEqual([])
})

test('a refused reply does not follow into another conversation', { plugins: [caller] }, async ($, on) => {
  const { at, clock } = engine(on)
  await start($)
  await seed($)
  at.refuse = () => ({ drop: 'a Stop stands' })
  await replyThroughNoun($, clock, 'design', 'take option B')
  expect(at.refusedReply).not.toBeNull()
  at.id = 's2'
  at.refuse = null
  await prompt($, 'hello')
  expect(at.refusedReply).toBeNull()
})

// Esc raises ui.key, which a test's $ cannot raise: the empty reply alone is covered.
test('an empty reply cancels it, sending nothing', async ($, on) => {
  const { submitted } = engine(on)
  await start($)
  await seed($)
  const b = await $.ui.mount(ROW)
  await b.press({ key: 'topics-open' } as any)
  await b.press({ key: 'topic-reply-design' } as any)
  await b.input({ key: 'topic-reply-input', text: '   ' } as any)
  expect(await b.find({ type: 'Input' } as any)).toBeUndefined()
  expect(submitted).toEqual([])
  await b.unmount()
})

// ---- The replies kept on their topic ----

// A turn that runs until `end`: a reply sent meanwhile waits for it.
const runningTurn = (at: { hold: Promise<void> | null }, clock: any) => {
  let end = () => {}
  at.hold = new Promise(resolve => (end = resolve))
  return async () => {
    at.hold = null
    end()
    await clock.settle()
  }
}
const repliesOf = (topics: readonly Topic[], label = 'design') => topics.find(t => t.label === label)?.replies
const reply = (text: string, over: Partial<TopicReply> = {}): TopicReply => ({ text, at: NOW, readAt: null, ...over })

test('a reply sent during a turn stays on its topic until the agent has read it and updated the topic', { plugins: [caller] }, async ($, on) => {
  const { at, clock, store } = engine(on)
  await start($)
  await track($, [sent('design', { state: 'awaiting', asks: [ASK] }), sent('release')])
  const endTurn = runningTurn(at, clock)
  await replyThroughNoun($, clock, 'design', ' take option B ')
  expect(repliesOf(at.register)).toEqual([reply('take option B')])
  // The agent's own fields stay as it left them.
  expect(at.register[0]).toMatchObject({ state: 'awaiting', asks: [ASK], updatedAt: NOW })
  // Updated by an agent that has not read it.
  await track($, [sent('design', { state: 'awaiting', asks: [ASK] })])
  expect(repliesOf(at.register)).toHaveLength(1)
  await endTurn()
  expect(repliesOf(at.register)?.[0]?.readAt).toBeGreaterThanOrEqual(NOW)
  expect(repliesOf((store['register:s1'] as any).topics)).toEqual(repliesOf(at.register))
  // Another topic's update is not about it.
  await track($, [sent('release')])
  expect(repliesOf(at.register)).toHaveLength(1)
  await track($, [sent('design')])
  expect(at.register[0]).not.toHaveProperty('replies')
  expect((store['register:s1'] as any).topics[0]).not.toHaveProperty('replies')
})

test('a reply that enters once the session is in another conversation leaves the topics there alone', { plugins: [caller] }, async ($, on) => {
  const { at, clock } = engine(on)
  await start($)
  await track($, [sent('design')])
  const endTurn = runningTurn(at, clock)
  await replyThroughNoun($, clock, 'design', 'take option B')
  at.id = 's2'
  await prompt($, 'hello')
  await track($, [sent('design')])
  const before = at.register
  await endTurn()
  expect(at.register).toEqual(before)
})

test('a reply sent before the mod noticed another conversation writes nothing of the last one there', { plugins: [caller] }, async ($, on) => {
  const { at, clock, logged, store } = engine(on, { store: { 'register:s2': { topics: [topic('release')], at: NOW } } })
  await start($)
  await track($, [sent('design')])
  // A resume whose session.load the mod missed.
  at.id = 's2'
  await replyThroughNoun($, clock, 'design', 'take option B')
  expect((store['register:s2'] as any).topics.map((t: Topic) => t.label)).toEqual(['release'])
  await prompt($, 'hello')
  expect(at.register.map(t => t.label)).toEqual(['release'])
  expect(logged).toEqual([])
})

test('a reply that enters before the mod noticed another conversation writes nothing of the last one there', { plugins: [caller] }, async ($, on) => {
  const { at, clock, store } = engine(on, { store: { 'register:s2': { topics: [topic('release')], at: NOW } } })
  await start($)
  await track($, [sent('design')])
  const endTurn = runningTurn(at, clock)
  await replyThroughNoun($, clock, 'design', 'take option B')
  at.id = 's2'
  await endTurn()
  expect((store['register:s2'] as any).topics.map((t: Topic) => t.label)).toEqual(['release'])
})

test('of two replies, an update takes away the one read and leaves the other', { plugins: [caller] }, async ($, on) => {
  const { at, clock } = engine(on)
  await start($)
  await track($, [sent('design')])
  await replyThroughNoun($, clock, 'design', 'first')
  const endTurn = runningTurn(at, clock)
  await replyThroughNoun($, clock, 'design', 'second')
  expect(repliesOf(at.register)?.map(r => [r.text, r.readAt === null])).toEqual([['first', false], ['second', true]])
  await track($, [sent('design')])
  expect(repliesOf(at.register)?.map(r => r.text)).toEqual(['second'])
  await endTurn()
  await track($, [sent('design')])
  expect(repliesOf(at.register)).toBeUndefined()
})

test('two replies sent at the same moment are told apart', () => {
  const one = addReply([topic('design')], 'design', { text: 'a' }, NOW)!
  const two = addReply(one.topics, 'design', { text: 'b' }, NOW)!
  expect(settleReply(two.topics, 'design', one.at, null)[0]?.replies).toEqual([reply('b', { at: NOW + 1 })])
  expect(addReply([topic('design', { state: 'done' })], 'design', { text: 'a' }, NOW)).toBeNull()
})

test('a refused reply leaves its topic', { plugins: [caller] }, async ($, on) => {
  const { at, clock, store } = engine(on)
  await start($)
  await track($, [sent('design')])
  const endTurn = runningTurn(at, clock)
  await replyThroughNoun($, clock, 'design', 'take option B')
  expect(repliesOf(at.register)).toHaveLength(1)
  at.refuse = () => ({ drop: 'a Stop stands' })
  await endTurn()
  expect(repliesOf(at.register)).toBeUndefined()
  expect(repliesOf((store['register:s1'] as any).topics)).toBeUndefined()
  expect(at.refusedReply).toMatchObject({ topic: 'design', text: 'take option B' })
})

const resumed = (on: any, replies: TopicReply[], over: Partial<Topic> = {}) => {
  const e = engine(on, { store: { 'register:s1': { topics: [topic('design', { state: 'awaiting', asks: [ASK], replies, ...over })], at: NOW } } })
  e.at.count = 12
  return e
}

test('a reply read before the session closed is still there after a resume, until the topic is updated', async ($, on) => {
  const { at } = resumed(on, [reply('take option B', { readAt: NOW })])
  await start($)
  expect(repliesOf(at.register)).toEqual([reply('take option B', { readAt: NOW })])
  expect(at.refusedReply ?? null).toBeNull()
  await track($, [sent('design')])
  expect(repliesOf(at.register)).toBeUndefined()
})

test('a reply the session closed on before the agent read it comes back as not sent after a resume', async ($, on) => {
  const { at, logged, store, submitted } = resumed(on, [reply('take option B'), reply('and test it', { at: NOW + 1 })])
  await start($)
  expect(at.register[0]).toMatchObject({ label: 'design', state: 'awaiting', asks: [ASK] })
  expect(repliesOf(at.register)).toBeUndefined()
  expect(repliesOf((store['register:s1'] as any).topics)).toBeUndefined()
  expect(at.refusedReply).toEqual({ at: NOW, topic: 'design', text: 'take option B\n\nand test it', reason: 'the session closed before the agent read it' })
  expect(logged).toHaveLength(1)
  expect(logged[0]).toContain('and test it')
  expect(submitted).toEqual([])
})

test('after a reload of the mod, a reply still waiting ends with the next update', { plugins: [caller] }, async ($, on) => {
  const { at, clock } = engine(on)
  await start($)
  await track($, [sent('design')])
  runningTurn(at, clock)
  await replyThroughNoun($, clock, 'design', 'take option B')
  await start($)
  expect(repliesOf(at.register)).toHaveLength(1)
  await track($, [sent('design')])
  expect(repliesOf(at.register)).toBeUndefined()
})

test('a topic replied to reads answered, with the text, for the person and not for the agent', () => {
  const t = topic('design', { state: 'awaiting', asks: [ASK], replies: [reply('take\noption B')] })
  expect(stateWord(t)).toBe('answered')
  expect(topicLineText([t])?.rest).toBe(' · answered: take option B')
  expect(foldedSummary(t)).toBe('take option B · next: build it · 1 done')
  expect(topicSteps(t).map(x => x.mark)).toEqual(['◇', '↩', '◻', '✔'])
  expect(registerText([t])).toContain('design · answered')
  expect(registerText([t])).toContain('↩ take\noption B')
  expect(reminder([t])).toContain('"design" (awaiting)')
  // A long one is cut where the topic stands on one line, and whole among its steps.
  const long = topic('design', { replies: [reply('x'.repeat(5000))] })
  expect(topicLineText([long])!.rest.length).toBeLessThan(250)
  expect(foldedSummary(long).length).toBeLessThan(250)
  expect(topicSteps(long)[0]?.text).toHaveLength(5000)
  // Closed by an agent that has not read it, it is done.
  expect(stateWord({ ...t, state: 'done' })).toBe('done')
})

test('the band shows a topic as answered once replied to from it', async ($, on) => {
  const { at, clock } = engine(on)
  await start($)
  await track($, [sent('design', { state: 'awaiting', asks: [ASK] })])
  runningTurn(at, clock)
  const b = await $.ui.mount(ROW)
  await b.press({ key: 'topics-open' } as any)
  await b.press({ key: 'topic-reply-design' } as any)
  void b.input({ key: 'topic-reply-input', text: 'take option B' } as any)
  await clock.settle()
  const text = JSON.stringify(await b.drawn())
  expect(text).toContain('answered')
  expect(text).toContain('take option B')
  expect(text).not.toContain('awaiting you')
  // Another reply can follow.
  expect(await b.find({ type: 'Button', key: 'topic-reply-design' } as any)).toBeDefined()
  await b.unmount()
})

// ---- One question at a time ----

const LABELS = { step: 'Choose the label', question: 'Pay in 3 parts, or 3 payments?' }
const FEES = { step: 'Settle the fees line', question: 'Keep it or hide it?' }
const BUTTON = { step: 'Name the button', question: 'Confirm or Pay now?' }
const QUESTIONS = [LABELS, FEES, BUTTON]
const kept = (ask: typeof LABELS, text: string, over: Partial<KeptAnswer> = {}): KeptAnswer => ({ ...ask, text, at: NOW, readAt: null, ...over })
const asking = (over: Partial<Topic> = {}) => topic('wording', { state: 'awaiting', asks: QUESTIONS, ...over })

const answerThroughNoun = async ($: any, clock: any, answers: object[], topicLabel = 'wording') => {
  const r = await $.command.run({ command: 'reply', args: JSON.stringify({ topic: topicLabel, answers }) } as any)
  await clock.advance(1)
  return r.text
}

test('the prompt of some answers names each question, and those that still wait', () => {
  expect(answersPrompt('wording', [{ ...LABELS, text: ' Pay in 3 parts\n' }, { ...FEES, text: 'Hide it' }], ['Name the button'])).toBe(
    [
      'Reply about the topic "wording":',
      '',
      'Answer to "Choose the label" (Pay in 3 parts, or 3 payments?)',
      'Pay in 3 parts',
      '',
      'Answer to "Settle the fees line" (Keep it or hide it?)',
      'Hide it',
      '',
      'Not answered yet: "Name the button".',
    ].join('\n'),
  )
  expect(answersPrompt('wording', [{ ...LABELS, text: 'Pay in 3 parts' }], [])).not.toContain('Not answered yet')
})

test('a topic with one of three questions answered still awaits the person, and says how many are', () => {
  const t = asking({ state: 'waiting', waitingOn: 'CI', answers: [kept(LABELS, 'Pay in 3 parts')] })
  expect(stateWord(t)).toBe('awaiting you, 1 of 3 answered · waiting on CI')
  expect(topicLineText([t])).toMatchObject({ mark: '◇', rest: ' · awaiting you, 1 of 3 answered: Settle the fees line · waiting on CI' })
  expect(foldedSummary(t)).toBe('for you: Settle the fees line (+1) · next: build it · 1 done')
  expect(topicSteps(t).map(x => [x.text, x.answer]).slice(0, 3)).toEqual([['Choose the label', 'Pay in 3 parts'], ['Settle the fees line', undefined], ['Name the button', undefined]])
  expect(registerText([t])).toContain('  ◇ Choose the label\n    Pay in 3 parts, or 3 payments?\n    ↩ Pay in 3 parts\n  ◇ Settle')
})

test('a topic reads answered once all its questions are, or after a reply to the whole of it', () => {
  const all = asking({ answers: [kept(LABELS, 'Pay in 3 parts'), kept(FEES, 'Hide it'), kept(BUTTON, 'Pay\nnow', { at: NOW + 1 })] })
  expect(stateWord(all)).toBe('answered')
  expect(topicLineText([all])?.rest).toBe(' · answered: Pay now')
  expect(foldedSummary(all)).toBe('Pay now · next: build it · 1 done')
  expect(stateWord(asking({ answers: [kept(LABELS, 'Pay in 3 parts')], replies: [reply('you choose')] }))).toBe('answered')
})

test('answers through the noun go out as one prompt, and leave the other questions open', { plugins: [caller] }, async ($, on) => {
  const { at, clock, store, submitted } = engine(on)
  await start($)
  await track($, [sent('wording', { state: 'awaiting', asks: QUESTIONS })])
  // What tells another mod that this one takes answers.
  expect(at.register[0]?.answers).toEqual([])
  const endTurn = runningTurn(at, clock)
  const answers = [{ ...LABELS, text: ' Pay in 3 parts ' }, { ...FEES, text: 'Hide it' }]
  expect(await answerThroughNoun($, clock, answers)).toBe('true')
  expect(at.register[0]?.answers).toEqual([kept(LABELS, 'Pay in 3 parts'), kept(FEES, 'Hide it')])
  expect(at.register[0]).not.toHaveProperty('replies')
  expect(stateWord(at.register[0]!)).toBe('awaiting you, 2 of 3 answered')
  await answerThroughNoun($, clock, [{ ...BUTTON, text: 'Pay now' }])
  expect(stateWord(at.register[0]!)).toBe('answered')
  await endTurn()
  expect(submitted).toEqual([
    { text: answersPrompt('wording', answers, ['Name the button']), asUser: true },
    { text: answersPrompt('wording', [{ ...BUTTON, text: 'Pay now' }], []), asUser: true },
  ])
  expect(at.register[0]?.answers?.every(a => a.readAt !== null)).toBe(true)
  expect((store['register:s1'] as any).topics[0].answers).toEqual(at.register[0]?.answers)
})

test('nothing goes without an answer, with a blank one, or for a topic that is not open', { plugins: [caller] }, async ($, on) => {
  const { at, clock, submitted } = engine(on)
  await start($)
  await track($, [sent('wording', { state: 'awaiting', asks: QUESTIONS }), sent('old', { state: 'done' })])
  expect(await answerThroughNoun($, clock, [])).toBe('false')
  expect(await answerThroughNoun($, clock, [{ ...LABELS, text: 'Pay in 3 parts' }, { ...FEES, text: '  ' }])).toBe('false')
  expect(await answerThroughNoun($, clock, [{ ...LABELS, text: 'Pay in 3 parts' }], 'old')).toBe('false')
  expect(submitted).toEqual([])
  expect(at.register[0]?.answers).toEqual([])
})

test('an answer stays on its question until the agent has read it and updated the topic', { plugins: [caller] }, async ($, on) => {
  const { at, clock } = engine(on)
  await start($)
  await track($, [sent('wording', { state: 'awaiting', asks: QUESTIONS })])
  const endTurn = runningTurn(at, clock)
  await answerThroughNoun($, clock, [{ ...LABELS, text: 'Pay in 3 parts' }])
  // Updated by an agent that has not read it, which words the question anew.
  await track($, [sent('wording', { state: 'awaiting', asks: [{ ...LABELS, question: 'Which of the two labels?' }, FEES, BUTTON] })])
  expect(stateWord(at.register[0]!)).toBe('awaiting you, 1 of 3 answered')
  await endTurn()
  expect(stateWord(at.register[0]!)).toBe('awaiting you, 1 of 3 answered')
  // Read, then asked again: it is open again.
  await track($, [sent('wording', { state: 'awaiting', asks: QUESTIONS })])
  expect(at.register[0]?.answers).toEqual([])
  expect(stateWord(at.register[0]!)).toBe('awaiting you')
})

test('an answer the agent has not read outlives its question, without counting for the others', { plugins: [caller] }, async ($, on) => {
  const { at, clock } = engine(on)
  await start($)
  await track($, [sent('wording', { state: 'awaiting', asks: QUESTIONS })])
  runningTurn(at, clock)
  await answerThroughNoun($, clock, [{ ...LABELS, text: 'Pay in 3 parts' }])
  await track($, [sent('wording', { state: 'awaiting', asks: [FEES, BUTTON] })])
  expect(at.register[0]?.answers).toHaveLength(1)
  expect(stateWord(at.register[0]!)).toBe('awaiting you')
  expect(topicSteps(at.register[0]!).map(x => `${x.mark} ${x.text}`)).toContain('↩ Pay in 3 parts')
  await track($, [sent('wording')])
  expect(stateWord(at.register[0]!)).toBe('answered')
})

test('refused answers leave their questions open, and come back each with its own', { plugins: [caller] }, async ($, on) => {
  const { at, clock, logged } = engine(on)
  await start($)
  await track($, [sent('wording', { state: 'awaiting', asks: QUESTIONS })])
  at.refuse = () => ({ drop: 'a Stop stands' })
  await answerThroughNoun($, clock, [{ ...LABELS, text: 'Pay in 3 parts' }, { ...FEES, text: ' Hide it ' }])
  expect(at.register[0]?.answers).toEqual([])
  expect(at.refusedReply).toMatchObject({ topic: 'wording', reason: 'a Stop stands', answers: [{ ...LABELS, text: 'Pay in 3 parts' }, { ...FEES, text: 'Hide it' }] })
  // As one text too, for who gives it back whole.
  expect(at.refusedReply?.text).toContain('Pay in 3 parts')
  expect(at.refusedReply?.text).toContain('Hide it')
  expect(logged).toHaveLength(1)
  expect(logged[0]).toContain('Hide it')
})

test('answers the session closed on come back as not sent after a resume, those read stay', async ($, on) => {
  const { at, logged } = resumed(on, [], { asks: QUESTIONS, answers: [kept(LABELS, 'Pay in 3 parts', { readAt: NOW }), kept(FEES, 'Hide it', { at: NOW + 1 })] })
  await start($)
  expect(at.register[0]?.answers).toEqual([kept(LABELS, 'Pay in 3 parts', { readAt: NOW })])
  expect(at.refusedReply).toMatchObject({ topic: 'design', answers: [{ ...FEES, text: 'Hide it' }], reason: 'the session closed before the agent read it' })
  expect(logged).toHaveLength(1)
})

test('a reply and answers the session closed on come back together, whole', async ($, on) => {
  const { at, logged } = resumed(on, [reply('and go on', { at: NOW + 1 })], { asks: QUESTIONS, answers: [kept(LABELS, 'Pay in 3 parts')] })
  await start($)
  expect(at.refusedReply).not.toHaveProperty('answers')
  expect(at.refusedReply?.text).toContain('and go on')
  expect(at.refusedReply?.text).toContain('Pay in 3 parts')
  expect(logged).toHaveLength(1)
})

test('refused answers stand until the same questions are answered, or the whole topic replied to', { plugins: [caller] }, async ($, on) => {
  const { at, clock } = engine(on)
  await start($)
  await track($, [sent('wording', { state: 'awaiting', asks: QUESTIONS })])
  const refuse = async () => {
    at.refuse = () => ({ drop: 'a Stop stands' })
    await answerThroughNoun($, clock, [{ ...LABELS, text: 'Pay in 3 parts' }, { ...FEES, text: 'Hide it' }])
    at.refuse = null
  }
  await refuse()
  await answerThroughNoun($, clock, [{ ...BUTTON, text: 'Pay now' }])
  expect(at.refusedReply?.answers).toHaveLength(2)
  await answerThroughNoun($, clock, [{ ...FEES, text: 'Hide it' }])
  expect(at.refusedReply?.answers).toEqual([{ ...LABELS, text: 'Pay in 3 parts' }])
  expect(at.refusedReply?.text).not.toContain('Hide it')
  await answerThroughNoun($, clock, [{ ...LABELS, text: 'Pay in 3 parts' }])
  expect(at.refusedReply).toBeNull()
  await refuse()
  await replyThroughNoun($, clock, 'wording', 'you choose')
  expect(at.refusedReply).toBeNull()
})

test('a refused reply to the whole topic stands when one question is answered', { plugins: [caller] }, async ($, on) => {
  const { at, clock } = engine(on)
  await start($)
  await track($, [sent('wording', { state: 'awaiting', asks: QUESTIONS })])
  at.refuse = () => ({ drop: 'a Stop stands' })
  await replyThroughNoun($, clock, 'wording', 'you choose')
  at.refuse = null
  await answerThroughNoun($, clock, [{ ...FEES, text: 'Hide it' }])
  expect(at.refusedReply?.text).toBe('you choose')
})

test('what is typed in the band is drawn again with its field, and does not pass to another question', async ($, on) => {
  engine(on)
  await start($)
  await track($, [sent('wording', { state: 'awaiting', asks: QUESTIONS })])
  const b = await $.ui.mount(ROW)
  await b.press({ key: 'topics-open' } as any)
  await b.press({ key: 'topic-answer-wording-1' } as any)
  const field = async () => (await b.find({ type: 'Input' } as any)) as any
  await b.input({ key: (await field()).key, text: 'Hide', kind: 'change' } as any)
  // The question before it goes: the field is drawn elsewhere.
  await track($, [sent('wording', { state: 'awaiting', asks: [FEES, BUTTON] })])
  expect(JSON.stringify(await b.drawn())).toContain('"Hide"')
  const before = (await field()).key
  await b.press({ key: 'topic-answer-wording-1' } as any)
  expect((await field()).key).not.toBe(before)
  expect(JSON.stringify(await b.drawn())).not.toContain('"Hide"')
  await b.unmount()
})

test('the band answers one question, and leaves the others to answer', async ($, on) => {
  const { at, submitted } = engine(on)
  await start($)
  await track($, [sent('wording', { state: 'awaiting', asks: QUESTIONS })])
  const b = await $.ui.mount(ROW)
  await b.press({ key: 'topics-open' } as any)
  await b.press({ key: 'topic-answer-wording-1' } as any)
  await b.input({ key: 'topic-reply-input-Settle the fees line', text: 'Hide it' } as any)
  expect(submitted).toEqual([{ text: answersPrompt('wording', [{ ...FEES, text: 'Hide it' }], ['Choose the label', 'Name the button']), asUser: true }])
  expect(await b.find({ type: 'Input' } as any)).toBeUndefined()
  const text = JSON.stringify(await b.drawn())
  expect(text).toContain('awaiting you, 1 of 3 answered')
  expect(text).toContain('Hide it')
  expect(await b.find({ type: 'Button', key: 'topic-answer-wording-1' } as any)).toBeUndefined()
  expect(await b.find({ type: 'Button', key: 'topic-answer-wording-2' } as any)).toBeDefined()
  expect(at.register[0]?.state).toBe('awaiting')
  await b.unmount()
})

test('a question the agent takes away while the person answers it keeps the field, and the answer names it', async ($, on) => {
  const { submitted } = engine(on)
  await start($)
  await track($, [sent('wording', { state: 'awaiting', asks: QUESTIONS })])
  const b = await $.ui.mount(ROW)
  await b.press({ key: 'topics-open' } as any)
  await b.press({ key: 'topic-answer-wording-0' } as any)
  await track($, [sent('wording', { state: 'awaiting', asks: [FEES] })])
  await b.input({ key: 'topic-reply-input-Choose the label', text: 'Pay in 3 parts' } as any)
  expect(submitted).toEqual([{ text: answersPrompt('wording', [{ ...LABELS, text: 'Pay in 3 parts' }], ['Settle the fees line']), asUser: true }])
  await b.unmount()
})

test('two questions of a topic with the same step are refused: the step tells them apart', () => {
  const ask = (step: string, question: string) => ({ step, question })
  const r = applyTopics([], { topics: [sent('wording', { state: 'awaiting', asks: [ask('Choose', 'This?'), ask(' Choose ', 'That?')] })] }, NOW)
  expect('error' in r && r.error).toContain('asks (two have the same step)')
  expect(applied({ asks: [ask('Choose', 'This?'), ask('Name it', 'This?')] })?.asks).toHaveLength(2)
})

test('the agent is told to keep the step of a question, and to put the questions of its answer in the asks', () => {
  const asks = TRACK.inputSchema.properties.topics.items.properties.asks.description
  expect(asks).toContain('keep its step word for word')
  expect(INSTRUCTION).toContain('A question your answer asks the user goes in the asks of its topic, even when nothing else changed this turn.')
})
