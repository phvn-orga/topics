// What the topics mod publishes. `register` is read by other mods (auto-model)
// and by the Orca companion: keep that key and the Topic shape stable. The
// other keys are the mod's own.

export type ModelName = 'haiku' | 'sonnet' | 'opus' | 'fable'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
/** `awaiting`: on the person; `waiting`: on something outside (CI, a review), named in `waitingOn`. */
export type TopicState = 'active' | 'awaiting' | 'waiting' | 'done'

/** A piece of work of the conversation, as the main thread last sent it. */
export type Topic = {
  /** Stable from one call to the next: a topic is found by it. */
  label: string
  state: TopicState
  /** The steps done, oldest first: each call adds the ones its turn finished. */
  history: string[]
  /** The steps that remain, the next one first; empty once done. */
  next: string[]
  /** The model and effort the remaining work calls for. */
  model: ModelName
  effort: Effort
  waitingOn?: string
  /** When the main thread last changed it (ms). */
  updatedAt: number
}

/** The band row's own state: whether the list is open, which topics the person folded or unfolded, the topic a reply is being typed for. */
export type TopicsView = {
  isOpen: boolean
  folded: Record<string, boolean>
  replyTo: string | null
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
  /** The handle of the conversation's first message as last seen under `id`: another one means a compaction or a rewind. */
  head: string | null
}

declare module 'claude-code' {
  interface PluginState {
    topics: {
      register: Topic[]
      view: Shaped<TopicsView>
      conversation: Shaped<TopicsConversation>
    }
  }
}
