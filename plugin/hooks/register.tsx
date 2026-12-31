// The topics mod: the main thread keeps a register of the conversation's
// topics with a tool of the mod (rules.ts), the register is published in the
// mod's state for whoever reads it (auto-model, the Orca companion), saved per
// conversation for a resume, and drawn as a band row (row.tsx) from which the
// person replies to a topic, as another mod does for them through
// `$.topics.reply`: to the whole topic, or to some of the questions it asks. A
// reply goes out as a prompt naming the topic, and stays on it until the agent has read it and updated the topic with the tool: the
// mod changes nothing else of a topic, so the agent knows of every change.
//
// The instruction to keep the register is told once per conversation, and
// again after a compaction or at a resume, which summarize away or predate the
// row that told it.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { INSTRUCTION, KEEP_MS, TOOL, addReply, applyTopics, entered, promptFor, recoveryText, registerText, reminder, saidBack, saidFrom, settleReply, stillRefused, takeUnread, topicFromSaved } from './rules'
import { drawLine, drawList, inputKey, isFolded } from './row'
import type { Recovery, RefusedReply, Topic, TopicAsk, TopicSaid, Topics, TopicsConversation, TopicsView } from '../types'

type $ = EngineInterface

// Plain, with no shape tag: other mods read it as it is.
const registerState = atom({ plugin: 'topics', key: 'register' } as const, [] as Topic[])
// Change a tag when its value's fields change: a value an earlier version stored outlives a reload.
const VIEW: TopicsView = { isOpen: false, folded: {}, replyTo: null }
const viewState = atom({ plugin: 'topics', key: 'view' } as const, VIEW, { shape: 'view-2' })
const NONE: TopicsConversation = { id: null, isTold: false, retell: null, head: null }
const conversationState = atom({ plugin: 'topics', key: 'conversation' } as const, NONE, { shape: 'conversation-3' })

const refusedState = atom({ plugin: 'topics', key: 'refusedReply' } as const, null as RefusedReply | null)

// The tool's full name, as TOOL.name gives it under this plugin: a matcher takes a literal.
const TOOL_FULL_NAME = 'mcp__topics__track_topics'

/** The noun as `engine.create` adds it: this mod's hook answers its call, so a call gets this only when it fails. */
const STUB: Topics = { reply: async () => false }

// ---- Telling the main thread ----

/** A row the agent reads and the person does not see; `deny` when the engine did not take it. */
function tell($: $, text: string) {
  return $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
}

async function hasRows($: $) {
  return (await $.session.messages({ as: 'api', last: 1 })).length > 0
}

// The oldest row a read returns, by its uuid; null for none. A read stops at
// the 4096 newest, so on a longer conversation that is not its first row:
// any row as old does, since a compaction takes it too.
async function headRow($: $): Promise<string | null> {
  const rows = await $.session.messages({ last: 4096 })
  return Array.isArray(rows) ? (rows[0]?.uuid ?? null) : null
}

// The fallback for accounts where a built-in plugin withholds session.compact:
// the history compared with the one last seen, at the main thread's prompt and
// at the end of its turns. Under another session id it is another
// conversation (a /clear, a resume or a branch whose session.load this mod
// missed), entered as such, never taken for a compaction. Under the same id, a
// compaction summarizes the oldest rows, so the head row last seen is gone and
// the engine refuses to read on from it; a rewind past it too. The row that
// told the instruction went with it. A conversation never told is told the
// instruction itself, at its first step.
async function noticeCompaction($: $) {
  const id = await $.session.id()
  if ((await read($, conversationState)).id !== id) await enter($, id, (await load($, id).catch(() => null)) ? 'resumed' : 'new')
  const last = (await read($, conversationState)).head
  const isGone = last !== null && !Array.isArray(await $.session.messages({ after: last }))
  if (last !== null && !isGone) return
  const head = await headRow($)
  await update($, conversationState, c => ({
    ...c,
    head,
    retell: c.retell ?? (isGone && c.isTold ? 'compacted' : null),
  }))
}

// What is owed to the main thread, at one of its steps: the instruction told
// again after a compaction or at a resume, else told for the first time. The
// claim is written first, so two steps racing tell it once; the head after
// telling is recorded, so the comparison does not take the compaction just
// told for another.
async function tellOwed($: $) {
  let owed: { why: Recovery | null } | null = null
  await update($, conversationState, c => {
    owed = c.retell !== null ? { why: c.retell } : !c.isTold ? { why: null } : null
    return owed ? { ...c, isTold: true, retell: null } : c
  })
  const o = owed as { why: Recovery | null } | null
  if (!o) return
  const text = o.why === null ? INSTRUCTION : recoveryText(o.why, await read($, registerState))
  if ((await tell($, text)).deny !== undefined) {
    await update($, conversationState, c => (o.why === null ? { ...c, isTold: false } : { ...c, retell: c.retell ?? o.why }))
    return
  }
  const head = await headRow($)
  await update($, conversationState, c => ({ ...c, head }))
}

// A main-thread step: the history compared where it is, then what is owed told. Never throws.
async function mainStep($: $, isComparing: boolean) {
  try {
    if (isComparing) await noticeCompaction($)
    await tellOwed($)
  } catch {}
}

// ---- Store: each conversation's register, under its session id, so a resume finds it ----

const PREFIX = 'register:'

// Saves one after another, each of what the state holds when it runs: two
// calls at once never leave the store with the earlier one's register.
let saving: Promise<void> = Promise.resolve()

// A failed write costs the register a resume, never the call under way.
async function saveNow($: $) {
  const run = saving.then(async () => {
    try {
      await $.store.set(`${PREFIX}${await $.session.id()}`, { topics: await read($, registerState), at: await $.clock.now() })
    } catch {}
  })
  saving = run
  await run
}

async function load($: $, id: string): Promise<Topic[] | null> {
  const saved = (await $.store.get(`${PREFIX}${id}`)) as { topics?: unknown } | undefined
  return Array.isArray(saved?.topics) ? saved.topics.map(topicFromSaved).filter((t): t is Topic => t !== null) : null
}

// Registers of conversations untouched for KEEP_MS go.
async function purge($: $) {
  const now = await $.clock.now()
  for (const key of await $.store.keys()) {
    if (!key.startsWith(PREFIX)) continue
    const saved = (await $.store.get(key)) as { at?: unknown } | undefined
    if (!saved || typeof saved.at !== 'number' || now - saved.at > KEEP_MS) await $.store.delete(key)
  }
}

// ---- Conversations ----

// The session entered conversation `id`: new (nothing told yet), resumed (its
// saved register back, the instruction told again) or continued (a branch or
// a rewind: the register and what was told go on with the rows it carried).
async function enter($: $, id: string, how: 'new' | 'resumed' | 'continued') {
  await update($, refusedState, () => null)
  if (how === 'continued') {
    await update($, conversationState, c => ({ ...c, id }))
    await saveNow($)
    return
  }
  const saved = how === 'resumed' ? await load($, id).catch(() => null) : null
  const { topics, unread } = takeUnread(saved ?? [])
  await update($, registerState, () => topics)
  await update($, viewState, () => VIEW)
  await update($, conversationState, () => ({ id, isTold: how === 'resumed', retell: how === 'resumed' ? ('resumed' as const) : null, head: null }))
  if (unread.length === 0) return
  // The prompts that waited for a turn to end went with the session that held them.
  await saveNow($)
  const at = await $.clock.now()
  for (const u of unread) await tellRefused($, promptFor(u.topic, u.said), { at, topic: u.topic, ...saidBack(u.said), reason: 'the session closed before the agent read it' })
}

// A reload loses who waited for the replies still to enter: they count as
// read, so that the agent's next change of the topic takes them away.
async function adoptReplies($: $) {
  const { unread } = takeUnread(await read($, registerState))
  if (unread.length === 0) return
  const now = await $.clock.now()
  const asRead = <R extends { readAt: number | null }>(r: R): R => ({ ...r, readAt: r.readAt ?? now })
  await update($, registerState, topics =>
    topics.map(t => ({ ...t, ...(t.replies ? { replies: t.replies.map(asRead) } : {}), ...(t.answers ? { answers: t.answers.map(asRead) } : {}) })),
  )
  await saveNow($)
}

// At the session's start, and again at a hot reload, which keeps the state:
// only a conversation the state does not hold yet is entered, as resumed when
// it already has rows (`--resume`, `--continue`).
async function start($: $) {
  // A conversation that does not read costs the register, never the command and the tool below.
  try {
    const id = await $.session.id()
    if ((await read($, conversationState)).id !== id) await enter($, id, (await hasRows($)) ? 'resumed' : 'new')
    else await adoptReplies($)
  } catch {}
  void purge($).catch(() => undefined)
  await $.command.register({ name: 'topics', description: "Prints this conversation's register of topics" })
  await $.tool.register({ ...TOOL, isDeferred: false })
}

// A /clear, a resume or a branch binds another session id; a rewind
// usually keeps it, and the history's comparison tells the instruction again.
async function afterLoad($: $, e: { id?: string; messages?: readonly unknown[] }, id: string) {
  if ((await read($, conversationState)).id === id) return
  await enter($, id, entered(e))
}

// ---- The tool ----

// The main thread's call: the register updated and saved, or why not. Its
// answer lists the open topics' labels, so the next call reuses them exactly.
async function onTool($: $, input: unknown, agentId: string | undefined) {
  if (agentId !== undefined) return { deny: `${TOOL.name} is the main thread's: a subagent does not keep topics.` }
  const now = await $.clock.now()
  let error: string | null = null
  let saved: Topic[] = []
  await update($, registerState, topics => {
    // Run again on a version miss: only the last run's outcome answers.
    error = null
    const r = applyTopics(topics, input, now)
    if ('error' in r) {
      error = r.error
      return topics
    }
    saved = r.topics
    return r.topics
  })
  if (error !== null) return { deny: error }
  await saveNow($)
  return { result: `Topics saved. ${reminder(saved)}` }
}

// ---- Replying ----

// Whether the register is of the conversation the session is in: a swap whose
// session.load this mod missed is noticed at the next prompt only, and a save
// before that would write the last conversation's topics over the new one's.
async function isCurrent($: $) {
  return (await read($, conversationState)).id === (await $.session.id())
}

/** What was sent about a topic: the prompt, and the time it is kept under; null when it is kept nowhere. */
type Sent = { prompt: string; at: number | null }

// Kept on its topic from the moment it is sent; nowhere when the topic is not
// open, or is of a conversation the session has left.
async function keepReply($: $, label: string, said: TopicSaid): Promise<Sent> {
  const none = { prompt: promptFor(label, said), at: null }
  if (!(await isCurrent($))) return none
  const now = await $.clock.now()
  let sent: Sent = none
  await update($, registerState, topics => {
    const r = addReply(topics, label, said, now)
    sent = r ? { prompt: promptFor(label, said, r.topics.find(t => t.label === label)), at: r.at } : none
    return r?.topics ?? topics
  })
  if (sent.at !== null) await saveNow($)
  return sent
}

// The prompt entered, so the agent reads the reply, or was refused. A branch
// since carried the reply under another session id; any other conversation
// holds no reply of that time, and is left as it is.
async function settleKept($: $, label: string, at: number, isRefused: boolean) {
  const readAt = isRefused ? null : await $.clock.now()
  await update($, registerState, topics => settleReply(topics, label, at, readAt))
  if (await isCurrent($)) await saveNow($)
}

// The person's words, sent as their own, naming the topic: the agent updates it
// with the tool. The prompt waits for the running turn to end, and the call
// answers when it enters, as the first of a turn.
async function submitReply($: $, label: string, said: TopicSaid, { prompt, at }: Sent) {
  const reason = await $.prompt.submit({ text: prompt, asUser: true, consent: 'Replied to a topic' }).then(
    r => r.drop,
    error => String(error),
  )
  if (at !== null) await settleKept($, label, at, reason !== undefined)
  // This mod's own prompt.submit hook may not hear its own prompt: settled here too.
  if (reason === undefined) await settleRefused($, prompt)
  else await tellRefused($, prompt, { at: await $.clock.now(), topic: label, ...saidBack(said), reason })
}

// The engine shows the reason of a hook's refusal, never the text. Coach and
// auto-model give the text back, in the prompt box or in the reason: the
// person has it then, and a line of this mod's would tell them twice.
async function tellRefused($: $, prompt: string, refused: RefusedReply) {
  await update($, refusedState, () => refused)
  if (refused.reason.includes(prompt) || (await $.prompt.read()).text.includes(prompt)) return
  $.ui.log(`topics: the reply to "${refused.topic}" was not sent (${refused.reason}): ${refused.text}`)
}

// A prompt went: a reply to the topic of the refused one, or answers to its questions, settle it.
async function settleRefused($: $, prompt: string) {
  const refused = await read($, refusedState)
  if (refused !== null && stillRefused(refused, prompt) !== refused) await update($, refusedState, r => r && stillRefused(r, prompt))
}

// The prompt waits for the running turn to end: the caller is not held until
// then. It goes from a timer, since the engine refuses a prompt sent under a
// hook that turn waits on, which the caller's may be.
async function replyFor($: $, topic: string, given: TopicSaid) {
  const said = saidFrom(given)
  const sent = said && (await keepReply($, topic, said))
  if (!said || !sent || sent.at === null) return false
  $.clock.after(0, () => void submitReply($, topic, said, sent))
  return true
}

// ---- The band row's acts ----

async function toggle($: $) {
  await update($, viewState, v => ({ ...v, isOpen: !v.isOpen, replyTo: null }))
}

async function fold($: $, label: string) {
  const t = (await read($, registerState)).find(x => x.label === label)
  if (!t) return
  await update($, viewState, v => ({ ...v, folded: { ...v.folded, [label]: !isFolded(t, v.folded) } }))
}

// What the open input holds, for the redraws that move it to another place of
// the list; no state, since typing draws nothing.
let typed = ''

// The input opens under the topic, or under the question, and takes the band's keys: the ring may
// stand on the reply button the person pressed, where autoFocus alone leaves it.
async function openReply($: $, label: string, ask: TopicAsk | null, requestId: string) {
  typed = ''
  await update($, viewState, v => ({ ...v, replyTo: { label, ask } }))
  await $.ui.focus({ requestId, key: inputKey(ask) }).catch(() => undefined)
}

async function closeReply($: $) {
  await update($, viewState, v => (v.replyTo === null ? v : { ...v, replyTo: null }))
}

async function sendReply($: $, label: string, ask: TopicAsk | null, text: string) {
  await closeReply($)
  const said = saidFrom(ask ? { answers: [{ ...ask, text }] } : { text })
  if (said) await submitReply($, label, said, await keepReply($, label, said))
}

export const register: Register = on => {
  on('engine.create', async (_, e, next) => ({ ...(await next(e)), topics: STUB }))
  on('topics.reply', async ($, e) => ({ value: await replyFor($, e.topic, e) }))

  on('session.start', async ($, e, next) => {
    await start($).catch(() => undefined)
    return next(e)
  })

  on('session.load', async ($, e, next) => {
    const r = await next(e)
    if (r.id !== undefined) await afterLoad($, e, r.id).catch(() => undefined)
    return r
  })

  // The real compaction, where the engine hands it to this mod: the
  // instruction is owed at the main thread's next step.
  on('session.compact', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined && e.trigger !== 'precompute' && r.skip === undefined) {
      await update($, conversationState, c => ({ ...c, retell: c.retell ?? 'compacted' })).catch(() => undefined)
    }
    return r
  })

  on('prompt.submit', async ($, e, next) => {
    await mainStep($, true)
    const r = await next(e)
    if (r.drop === undefined) await settleRefused($, e.text).catch(() => undefined)
    return r
  })

  // What the event owes is told at the turn's start; the history is compared at its end.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) await mainStep($, false)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) await mainStep($, true)
    return result
  })

  on('tool.run', { tool: TOOL_FULL_NAME }, async ($, e) => onTool($, e, (e as { agentId?: string }).agentId)).catch(() => ({
    deny: `The topics mod failed while saving the topics; call ${TOOL.name} again.`,
  }))

  on('command.run', { command: 'topics' }, async ($, e) => ({ text: registerText(await read($, registerState)), isTextDisplayOnly: true as const }))

  // Esc in the reply input cancels it; the key goes on and hands the keys back to the prompt.
  on('ui.key', { component: 'AbovePrompt', key: 'escape' }, async ($, e, next) => {
    await closeReply($).catch(() => undefined)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.plugin !== 'topics' || e.props.hasSurvey) return next(e)
    const topics = await read($, registerState)
    if (topics.length === 0) return next(e)
    const els = $.ui.resolve(e)
    const cols = e.props.bodyColumns
    const v = await read($, viewState)
    if (!v.isOpen) return drawLine(els, topics, cols, () => void toggle($)) ?? next(e)
    return drawList(els, topics, v, typed, cols, {
      close: () => void toggle($),
      fold: label => void fold($, label),
      reply: (label, ask) => void openReply($, label, ask, e.requestId),
      type: text => void (typed = text),
      send: (label, ask, text) => void sendReply($, label, ask, text),
    })
  })
}
