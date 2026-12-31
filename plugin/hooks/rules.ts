// The register's rules, pure so the tests pin each one: what a topic is, the
// tool the main thread keeps the register with, what a call of it changes,
// and the texts the agent and the person read.

import type { Effort, ModelName, Recovery, Topic, TopicAsk, TopicReply, TopicState, TopicWait } from '../types'

export const MODELS: readonly ModelName[] = ['haiku', 'sonnet', 'opus', 'fable']
export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
export const TOPIC_STATES: readonly TopicState[] = ['active', 'awaiting', 'waiting', 'done']

export const isOpen = (t: { state: TopicState }) => t.state !== 'done'

/** How many topics the conversation keeps, done ones included: past it the oldest done go first. */
export const TOPIC_KEEP = 40
/** How many done steps a topic keeps, the latest. */
export const HISTORY_KEEP = 60
const NEXT_MAX = 20
const LABEL_MAX = 80
const STEP_MAX = 200
/** A question may carry its options, which a cut would lose. */
const QUESTION_MAX = 600
/** How long a conversation's register is kept for a resume after its last change. */
export const KEEP_MS = 30 * 24 * 3600 * 1000

/** A model name to its family, `claude-opus-5-5` to `opus`; null for none of the four. */
export const familyOf = (model: unknown): ModelName | null => {
  if (typeof model !== 'string') return null
  const m = model.toLowerCase()
  return MODELS.find(x => m === x || m.includes(x)) ?? null
}

const isEffort = (v: unknown): v is Effort => typeof v === 'string' && (EFFORTS as readonly string[]).includes(v)

const WAIT_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['ci', 'review', 'agents', 'run', 'approval', 'other'] },
    repo: { type: 'string' },
    pr: { type: 'integer' },
    url: { type: 'string' },
    request: { type: 'integer' },
  },
  required: ['kind'],
  description: "What a waiting topic waits on. ci, review: with repo (owner/name) and pr; agents: your subagents or workflows; run: one elsewhere, with url; approval: a request you filed with the approvals tool, with request (its number), and no ask for it in asks; its answer arrives as a prompt naming it, and approved or refused the topic then moves on; other.",
}

/** The tool the main thread keeps its topics with: its name, what it is told, its input. */
export const TOOL = {
  name: 'track_topics',
  description: [
    'Keep the register of the topics of this conversation: the pieces of work under way (a design, a feature, an investigation, a review), what you did and what remains.',
    'Call it at the end of every turn that opened, advanced, paused or closed a topic, before your final answer; skip it for a turn that only answered a side question.',
    'Send only the topics this turn changed, each whole: a topic is found by its label, so copy an existing label exactly.',
    "For each: state (active: you work on it; awaiting: it waits for the user, ask the question in your answer and give it in asks. A step whose approval you requested with the approvals tool is not awaiting: the request already asks, so the topic is waiting, with wait { kind: 'approval', request }; waiting: it waits on something outside, such as CI, a review or a merge, named in waitingOn and typed in wait; done: nothing remains); done: the steps THIS turn finished, short and concrete, added to the topic's history (empty if none); next: every step that remains for you, the next one first, as a short task list (empty when done); asks: the steps that wait for the user, in any open state, each with its question, left out of next; and model and effort: the level the REMAINING work calls for, not the topic as a whole. A design left with a pull request to merge is haiku low.",
    'To take a topic out of the register altogether (one opened by mistake, or the user asks), send its label with remove: true; a finished topic is done, not removed.',
    'The person sees the register and may reply to a topic: the reply arrives as a prompt naming it. Update that topic yourself from what the reply says.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      topics: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          properties: {
            label: { type: 'string', description: 'A short name, under 80 characters, stable from one call to the next.' },
            state: { type: 'string', enum: [...TOPIC_STATES] },
            done: { type: 'array', items: { type: 'string' }, description: 'The steps this turn finished.' },
            next: { type: 'array', items: { type: 'string' }, description: 'The steps that remain for you, the next one first.' },
            asks: {
              type: 'array',
              items: { type: 'object', properties: { step: { type: 'string' }, question: { type: 'string' } }, required: ['step', 'question'] },
              description: 'The steps that wait for the user; at least one when awaiting. None for an approval requested with the approvals tool.',
            },
            model: { type: 'string', enum: [...MODELS] },
            effort: { type: 'string', enum: [...EFFORTS] },
            waitingOn: { type: 'string' },
            wait: WAIT_SCHEMA,
            remove: { type: 'boolean', description: 'Takes the topic out of the register; the other fields are then ignored.' },
          },
          // Every field but the label is checked by applyTopics, so that a removal can send the label alone.
          required: ['label'],
        },
      },
    },
    required: ['topics'],
  },
}

/** What the main thread is told once per conversation, and again after a compaction or at a resume. */
export const INSTRUCTION = `You keep this conversation's register of topics with the ${TOOL.name} tool: at the end of every turn that opened, advanced, paused or closed a piece of work, update the topics it changed, with what remains and the level that remaining work calls for. A subagent does not call it.`

/** The open topics by their exact labels, so that the next call updates them rather than adding near-duplicates. */
export const reminder = (topics: readonly Topic[]): string => {
  const open = topics.filter(isOpen)
  if (open.length === 0) return 'No topic is open.'
  return `Open topics (reuse these labels exactly): ${open.map(t => `"${t.label}" (${t.state})`).join(', ')}.`
}

/** The instruction with the open topics' labels: what a compaction or a resume tells again. */
export const standing = (topics: readonly Topic[]) => `${INSTRUCTION}\n${reminder(topics)}`

export const recoveryText = (why: Recovery, topics: readonly Topic[]) =>
  `${why === 'compacted' ? 'The conversation was just compacted or rewound.' : 'The conversation was resumed.'} What the topics mod told you earlier still holds:\n\n${standing(topics)}`

// A step list as the tool takes it: a list of strings, or one string for one step.
const isSteps = (v: unknown) => typeof v === 'string' || (Array.isArray(v) && v.every(x => typeof x === 'string'))
const steps = (v: unknown): string[] =>
  (typeof v === 'string' ? [v] : Array.isArray(v) ? v : []).map(x => String(x).trim().slice(0, STEP_MAX)).filter(Boolean)

/** One ask as the tool takes it; null when its step or its question is missing. */
const askFrom = (v: unknown): TopicAsk | null => {
  const { step, question } = (v ?? {}) as Record<string, unknown>
  if (typeof step !== 'string' || typeof question !== 'string' || !step.trim() || !question.trim()) return null
  return { step: step.trim().slice(0, STEP_MAX), question: question.trim().slice(0, QUESTION_MAX) }
}

const isAsks = (v: unknown) => v == null || (Array.isArray(v) && v.every(x => askFrom(x) !== null))
const asksFrom = (v: unknown): TopicAsk[] => (Array.isArray(v) ? v : []).map(askFrom).filter((a): a is TopicAsk => a !== null).slice(0, NEXT_MAX)

/** What a topic waits on, by kind; null for what does not read: the words of `waitingOn` are then all there is. */
export const waitFrom = (v: unknown): TopicWait | null => {
  const { kind, repo, pr, url, request } = (v ?? {}) as Record<string, unknown>
  if (kind === 'agents' || kind === 'other') return { kind }
  if (kind === 'run') return typeof url === 'string' && /^https?:\/\/\S+$/.test(url) ? { kind, url } : null
  if (kind === 'approval') return typeof request === 'number' && Number.isInteger(request) && request >= 1 ? { kind, request } : null
  if (kind !== 'ci' && kind !== 'review') return null
  if (typeof repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repo) || typeof pr !== 'number' || !Number.isInteger(pr) || pr < 1) return null
  return { kind, repo, pr }
}

// The optional fields, each there only when it holds something.
const optional = (asks: TopicAsk[], waitingOn: string | undefined, wait: TopicWait | null, replies: TopicReply[]) => ({
  ...(asks.length > 0 ? { asks } : {}),
  ...(waitingOn ? { waitingOn } : {}),
  ...(wait ? { wait } : {}),
  ...(replies.length > 0 ? { replies } : {}),
})

const repliesFrom = (v: unknown): TopicReply[] =>
  (Array.isArray(v) ? v : []).flatMap(x => {
    const { text, at, readAt } = (x ?? {}) as Record<string, unknown>
    return typeof text === 'string' && typeof at === 'number' ? [{ text, at, readAt: typeof readAt === 'number' ? readAt : null }] : []
  })

/** A topic as it was saved, or null when it does not read as one. */
export const topicFromSaved = (v: unknown): Topic | null => {
  if (!v || typeof v !== 'object') return null
  const t = v as Record<string, unknown>
  const state = TOPIC_STATES.find(x => x === t.state)
  const model = familyOf(t.model)
  if (typeof t.label !== 'string' || !state || !model || !isEffort(t.effort) || typeof t.updatedAt !== 'number') return null
  return {
    label: t.label,
    state,
    history: steps(t.history),
    next: steps(t.next),
    model,
    effort: t.effort,
    ...optional(asksFrom(t.asks), typeof t.waitingOn === 'string' ? t.waitingOn : undefined, waitFrom(t.wait), repliesFrom(t.replies)),
    updatedAt: t.updatedAt,
  }
}

/**
 * The register after a call of the tool: each topic sent replaces the one of
 * its label, or comes last when new; the others stay. The replies the agent
 * had read go, those it had not stay. Past TOPIC_KEEP the
 * oldest done topics go. What does not read is refused with the reason, so
 * the model can send it again.
 */
export const applyTopics = (prev: readonly Topic[], input: unknown, now: number): { topics: Topic[] } | { error: string } => {
  const sent = (input as { topics?: unknown } | null)?.topics
  if (!Array.isArray(sent) || sent.length === 0) return { error: 'topics must be a non-empty list. Nothing was saved.' }
  const next = [...prev]
  for (const [i, v] of sent.entries()) {
    const t = (v ?? {}) as Record<string, unknown>
    const label = typeof t.label === 'string' ? t.label.trim().slice(0, LABEL_MAX) : ''
    if (t.remove === true) {
      const at = next.findIndex(x => x.label === label)
      if (at < 0) return { error: `Topic ${i + 1} "${label}": no topic has this label. Nothing was saved.` }
      next.splice(at, 1)
      continue
    }
    const state = TOPIC_STATES.find(x => x === t.state)
    const model = familyOf(t.model)
    const missing = [
      !label && 'label',
      !state && `state (one of ${TOPIC_STATES.join(', ')})`,
      !isSteps(t.done) && 'done (a list of steps)',
      !isSteps(t.next) && 'next (a list of steps)',
      !isAsks(t.asks) && 'asks (a list of { step, question })',
      !model && `model (one of ${MODELS.join(', ')})`,
      !isEffort(t.effort) && `effort (one of ${EFFORTS.join(', ')})`,
    ].filter(Boolean)
    if (missing.length > 0 || !state || !model || !isEffort(t.effort)) {
      return { error: `Topic ${i + 1}${label ? ` "${label}"` : ''}: missing or invalid ${missing.join(', ')}. Nothing was saved.` }
    }
    const before = next.find(x => x.label === label)
    const waitingOn = state === 'waiting' && typeof t.waitingOn === 'string' && t.waitingOn.trim() ? t.waitingOn.trim().slice(0, LABEL_MAX) : undefined
    const topic: Topic = {
      label,
      state,
      history: [...(before?.history ?? []), ...steps(t.done)].slice(-HISTORY_KEEP),
      next: state === 'done' ? [] : steps(t.next).slice(0, NEXT_MAX),
      model,
      effort: t.effort,
      ...optional(state === 'done' ? [] : asksFrom(t.asks), waitingOn, state === 'waiting' ? waitFrom(t.wait) : null, unreadOf(before)),
      updatedAt: now,
    }
    const at = next.findIndex(x => x.label === topic.label)
    if (at < 0) next.push(topic)
    else next[at] = topic
  }
  while (next.length > TOPIC_KEEP) {
    const oldestDone = next.findIndex(t => !isOpen(t))
    next.splice(oldestDone < 0 ? 0 : oldestDone, 1)
  }
  return { topics: next }
}

const unreadOf = (t: Topic | undefined) => (t?.replies ?? []).filter(r => r.readAt === null)

const withReplies = ({ replies: _, ...t }: Topic, replies: TopicReply[]): Topic => ({ ...t, ...(replies.length > 0 ? { replies } : {}) })

/** The register with a reply just sent to an open topic, and that reply; null when no open topic has the label. */
export const addReply = (topics: readonly Topic[], label: string, text: string, now: number): { topics: Topic[]; reply: TopicReply } | null => {
  const t = topics.find(x => x.label === label && isOpen(x))
  if (!t) return null
  const before = t.replies ?? []
  // A reply is found again by its time.
  const reply = { text: text.trim(), at: Math.max(now, (before.at(-1)?.at ?? 0) + 1), readAt: null }
  return { topics: topics.map(x => (x === t ? withReplies(t, [...before, reply]) : x)), reply }
}

/** The register once a reply reached the agent at `readAt`, or, null, was refused. */
export const settleReply = (topics: Topic[], label: string, at: number, readAt: number | null): Topic[] =>
  topics.map(t => {
    if (t.label !== label || !t.replies?.some(r => r.at === at)) return t
    return withReplies(t, readAt === null ? t.replies.filter(r => r.at !== at) : t.replies.map(r => (r.at === at ? { ...r, readAt } : r)))
  })

/** The register without the replies the agent has not read, and those by topic, the texts of one joined. */
export const takeUnread = (topics: readonly Topic[]): { topics: Topic[]; unread: { topic: string; text: string }[] } => ({
  topics: topics.map(t => (unreadOf(t).length > 0 ? withReplies(t, t.replies!.filter(r => r.readAt !== null)) : t)),
  unread: topics.flatMap(t => (unreadOf(t).length > 0 ? [{ topic: t.label, text: unreadOf(t).map(r => r.text).join('\n\n') }] : [])),
})

/** Whether the person replied and the agent has yet to take it into account. */
export const isAnswered = (t: Topic) => isOpen(t) && (t.replies?.length ?? 0) > 0

/** Whether the topic waits for the person: a question they have not answered is enough, whatever state the agent gave. */
export const isAwaiting = (t: Topic) => isOpen(t) && !isAnswered(t) && (t.state === 'awaiting' || (t.asks?.length ?? 0) > 0)

/** The topic last changed; null without any. */
export const latestTopic = (topics: readonly Topic[]): Topic | null =>
  topics.reduce<Topic | null>((a, t) => (a === null || t.updatedAt >= a.updatedAt ? t : a), null)

/** The topics in the order the list shows them: open ones, then done ones, each the latest first. */
export const topicsOrder = (topics: readonly Topic[]): Topic[] => {
  const latestFirst = [...topics].sort((a, b) => b.updatedAt - a.updatedAt)
  return [...latestFirst.filter(isOpen), ...latestFirst.filter(t => !isOpen(t))]
}

// What a `waiting` topic waits on outside, in words; null in another state.
const outsideOf = (t: Topic) => {
  if (t.state !== 'waiting') return null
  const on = t.waitingOn ?? (t.wait?.kind === 'approval' ? `approval ${t.wait.request}` : undefined)
  return on ? `waiting on ${on}` : 'waiting'
}

/** A state in words, as the person reads it: what the topic is for them, then what it also waits on outside. */
export const stateWords = (t: Topic): [string, ...string[]] => {
  const outside = outsideOf(t)
  const forPerson = isAnswered(t) ? 'answered' : isAwaiting(t) ? 'awaiting you' : null
  if (forPerson === null) return [outside ?? t.state]
  return outside === null ? [forPerson] : [forPerson, outside]
}

/** The same on one line. */
export const stateWord = (t: Topic) => stateWords(t).join(' · ')

/**
 * How the session entered another conversation, from what `session.load`
 * bound: a saved one by its id alone (resumed); rows carried over, a branch
 * or a rewind (continued, the register going on with them); none (cleared).
 */
export const entered = (e: { id?: string; messages?: readonly unknown[] }): 'resumed' | 'continued' | 'new' =>
  (e.messages?.length ?? 0) > 0 ? 'continued' : e.id !== undefined && e.messages === undefined ? 'resumed' : 'new'

/** The prompt a reply to a topic goes out as: the agent knows which topic it answers, and updates it itself. */
export const replyPrompt = (label: string, text: string) => `${replyHead(label)}\n\n${text.trim()}`

const replyHead = (label: string) => `Reply about the topic "${label}":`

/** Whether a prompt that went is a reply to this topic, sent by the mod or by the person from the prompt box, a draft around it. */
export const isReplyTo = (label: string, prompt: string) => prompt.includes(replyHead(label))

/** The register as text, for `/topics`. */
export const registerText = (topics: readonly Topic[]): string => {
  if (topics.length === 0) return 'No topic recorded yet in this conversation.'
  return topicsOrder(topics)
    .map(t => {
      const head = `${t.label} · ${stateWord(t)}${isOpen(t) ? ` · ${t.model} ${t.effort}` : ''}`
      const asks = (t.asks ?? []).flatMap(a => [`  ◇ ${a.step}`, `    ${a.question}`])
      const replies = isAnswered(t) ? t.replies!.map(r => `  ↩ ${r.text}`) : []
      const lines = [...asks, ...replies, ...t.next.map((s, i) => `  ${i === 0 && t.state === 'active' ? '◼' : '◻'} ${s}`), ...t.history.slice(-3).map(s => `  ✔ ${s}`)]
      return [head, ...lines].join('\n')
    })
    .join('\n\n')
}
