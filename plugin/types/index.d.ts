// What the topics mod publishes, and its noun `$.topics`. `register` is read by
// other mods (auto-model) and by the Orca companion, which reads `refusedReply`
// too: keep both keys and their shapes stable. The other keys are the mod's own.

export type ModelName = 'haiku' | 'sonnet' | 'opus' | 'fable'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
/** `awaiting`: on the person; `waiting`: on something outside (CI, a review), in words in `waitingOn` and by kind in `wait`. */
export type TopicState = 'active' | 'awaiting' | 'waiting' | 'done'

/** A step that waits for the person, and the question they answer to free it. */
export type TopicAsk = { step: string; question: string }

/** What a `waiting` topic waits on, by kind; `repo` is `owner/name`, `agents` the session's own subagents and workflows, `run` one elsewhere, `approval` a request of the approvals mod by its id. */
export type TopicWait =
  | { kind: 'ci' | 'review'; repo: string; pr: number }
  | { kind: 'agents' }
  | { kind: 'run'; url: string }
  | { kind: 'approval'; request: number }
  | { kind: 'other' }

/** A reply of the person to a topic, still to be taken into account. */
export type TopicReply = {
  text: string
  /** When it was sent (ms), no two alike on one topic. */
  at: number
  /** When it reached the agent (ms); null while it waits for the running turn to end. */
  readAt: number | null
}

/** What the person answers to one question of a topic: the question as they read it, and their text. */
export type TopicAnswer = TopicAsk & { text: string }

/** An answer still to be taken into account; those sent together share their `at`. */
export type KeptAnswer = TopicAnswer & Pick<TopicReply, 'at' | 'readAt'>

/** What the person says about a topic: a reply to the whole of it, or answers to some of its questions. */
export type TopicSaid = { text: string } | { answers: TopicAnswer[] }

/** A piece of work of the conversation, as the main thread last sent it, with the replies it has yet to take into account. */
export type Topic = {
  /** Stable from one call to the next: a topic is found by it. */
  label: string
  state: TopicState
  /** The steps done, oldest first: each call adds the ones its turn finished. */
  history: string[]
  /** The steps that remain for the agent, the next one first; empty once done. */
  next: string[]
  /** The steps that wait for the person, whatever the open state; absent without any. */
  asks?: TopicAsk[]
  /** The model and effort the remaining work calls for. */
  model: ModelName
  effort: Effort
  waitingOn?: string
  /** Absent when the agent gave none, or one that does not read. */
  wait?: TopicWait
  /**
   * The person's replies, oldest first; absent without any. A change of the
   * topic by the main thread takes away those it has read and leaves the others.
   */
  replies?: TopicReply[]
  /**
   * The person's answers to some of its questions, oldest first, kept as the
   * replies are. The question of `asks` with the same `step` is answered; one
   * the agent took away before it read the answer has none. Empty without
   * any; absent, the mod that wrote the topic takes whole replies only.
   */
  answers?: KeptAnswer[]
  /** When the main thread last changed it (ms): a reply does not move it. */
  updatedAt: number
}

/** The band row's own state: whether the list is open, which topics the person folded or unfolded, the topic a reply is being typed for and, for an answer, its question. */
export type TopicsView = {
  isOpen: boolean
  folded: Record<string, boolean>
  replyTo: { label: string; ask: TopicAsk | null } | null
}

/** Why the instruction is told again. */
export type Recovery = 'compacted' | 'resumed'

/** What the mod keeps of the conversation it follows. */
export type TopicsConversation = {
  /** The session id the register belongs to; null before the first start. */
  id: string | null
  /** Whether the main thread was told to keep the register. */
  isTold: boolean
  /** The instruction to tell again at the next main-thread step, and why. */
  retell: Recovery | null
  /** The uuid of the oldest row read under `id`: gone, the conversation was compacted or rewound. */
  head: string | null
}

/**
 * The last reply to a topic whose prompt was refused (a mod, a settings hook,
 * a Stop) or failed to send, or that the session closed on before the agent
 * read it, with the person's text. Null once a later reply to that topic goes,
 * or in another conversation. Refused answers go once their questions are
 * answered, the others staying.
 */
export type RefusedReply = {
  /** When it was refused (ms). */
  at: number
  /** The topic's label. */
  topic: string
  /** The reply, or the answers as one text. */
  text: string
  /** The answers, each with its question; absent for a reply to the whole topic. */
  answers?: TopicAnswer[]
  /** Why, in the words of what refused it. */
  reason: string
}

/** `$.topics`, for whoever shows the register elsewhere. */
export type Topics = {
  /**
   * Sends the person's reply to a topic, as the band's buttons do: a prompt of
   * theirs naming the topic, which starts a turn once the session is idle.
   * With `answers`, it answers the questions named, in one prompt that also
   * says which still wait. False, and nothing sent, when no open topic has
   * that label or a text is blank. It does not wait for the prompt to enter:
   * one refused after it shows in the state's `refusedReply`. The reply is in
   * the topic's `replies`, or its `answers`, once this gives true.
   *
   * @example
   * await $.topics.reply({ topic: topic.label, text: 'take option B' })
   * await $.topics.reply({ topic: topic.label, answers: [{ ...topic.asks[0], text: 'Redis' }] })
   */
  reply: (request: { topic: string } & TopicSaid) => Promise<boolean>
}

declare module 'claude-code' {
  interface EngineInterface {
    topics: Topics
  }
  interface PluginState {
    topics: {
      register: Topic[]
      view: Shaped<TopicsView>
      conversation: Shaped<TopicsConversation>
      refusedReply: RefusedReply | null
    }
  }
}
