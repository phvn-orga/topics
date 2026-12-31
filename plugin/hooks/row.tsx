// The band row: closed, the topic last changed on one line, a click opening
// the list; open, the whole register in a frame, open topics first, each with
// its steps as Claude Code draws a task list. A click on a topic's heading
// folds it; an open topic has a reply button, which opens an input under its
// heading, and each question it asks an answer button, which opens it there.
// The row is drawn whole: when it is taller than the band's room, the engine
// scrolls it in its own window.

import { answerTo, isAnswered, isAwaiting, isOpen, latestTopic, openAsks, stateWord, stateWords, strayAnswers, topicsOrder } from './rules'
import type { Topic, TopicAsk, TopicsView } from '../types'

type Elements = { Box: any; Text: any; Button: any; Input: any }

const INK = '#e6e6e6'
const DIM = '#7f848e'
const FRAME = '#8b929e'
const YELLOW = '#e5c07b'
const PILL = '#3e4451'
// The accent of Claude Code's own dot before a heading.
const BULLET = '#e5935a'

/** The key of the reply input, one at a time under the topic or the question it answers: each its own, so that no text passes from one to another. */
export const inputKey = (ask: TopicAsk | null) => (ask ? `topic-reply-input-${ask.step}` : 'topic-reply-input')

// A topic's state as a mark and a color: open ones in the accent, a wait in yellow, done set back.
const STATE_MARK: Record<Topic['state'], { mark: string; color: string }> = {
  active: { mark: '◆', color: BULLET },
  awaiting: { mark: '◇', color: YELLOW },
  waiting: { mark: '◇', color: YELLOW },
  done: { mark: '✓', color: DIM },
}

// One the person answered is the agent's to move.
const markOf = (t: Topic) => STATE_MARK[isAnswered(t) ? 'active' : isAwaiting(t) ? 'awaiting' : t.state]

const REPLY_LINE_MAX = 200
/** The person's last reply or answer on one line, cut: it can be of any length. */
const replyLine = (t: Topic) => {
  const last = [...(t.replies ?? []), ...(t.answers ?? [])].reduce((a, r) => (r.at >= a.at ? r : a))
  const text = last.text.replace(/\s+/g, ' ')
  return text.length > REPLY_LINE_MAX ? `${text.slice(0, REPLY_LINE_MAX - 1)}…` : text
}

const capital = (s: string) => `${s[0]?.toUpperCase() ?? ''}${s.slice(1)}`

/** The closed row's line: the topic last changed, what remains of it, and how many others are open. */
export const topicLineText = (topics: readonly Topic[]): { mark: string; color: string; label: string; rest: string } | null => {
  const latest = latestTopic(topics)
  if (!latest) return null
  const s = markOf(latest)
  const step = isAnswered(latest) ? replyLine(latest) : ((isAwaiting(latest) ? openAsks(latest)[0]?.step : undefined) ?? latest.next[0])
  const [state, ...outside] = stateWords(latest)
  const detail = [step ? `${state}: ${step}` : state, ...outside].join(' · ')
  const others = topics.filter(t => t !== latest && isOpen(t)).length
  return { mark: s.mark, color: s.color, label: latest.label, rest: ` · ${detail}${others > 0 ? ` · +${others} open` : ''}` }
}

// A step as Claude Code draws its task list: done ticked and struck through,
// the step under way filled, the ones after it hollow. A step that waits for
// the person takes the mark of an awaiting topic.
const STEP = { done: '✔', current: '◼', pending: '◻', ask: STATE_MARK.awaiting.mark, reply: '↩' }

type Step = { mark: string; text: string; kind: 'done' | 'current' | 'pending' | 'ask' | 'reply'; question?: string; answer?: string }

/** A topic's steps, in order: what waits for the person with what they answered, what they replied, what remains, the first of it under way while the topic is active, then its history. */
export const topicSteps = (t: Topic): Step[] => [
  ...(t.asks ?? []).map(a => ({ mark: STEP.ask, text: a.step, kind: 'ask' as const, question: a.question, answer: answerTo(t, a)?.text })),
  ...(isOpen(t) ? [...(t.replies ?? []), ...strayAnswers(t)] : []).map(r => ({ mark: STEP.reply, text: r.text, kind: 'reply' as const })),
  ...t.next.map((text, i) =>
    i === 0 && t.state === 'active' ? { mark: STEP.current, text, kind: 'current' as const } : { mark: STEP.pending, text, kind: 'pending' as const },
  ),
  ...t.history.map(text => ({ mark: STEP.done, text, kind: 'done' as const })),
]

/** Whether a topic shows folded, on its heading's line alone: as the person set it, else done ones folded. */
export const isFolded = (t: Topic, folded: Readonly<Record<string, boolean>>) => folded[t.label] ?? t.state === 'done'

const firstOf = (name: string, steps: readonly string[]) => (steps[0] ? `${name}: ${steps[0]}${steps.length > 1 ? ` (+${steps.length - 1})` : ''}` : null)

/** A folded topic's summary, after its heading: the person's last reply, else the first step that still waits for them, the next one, and how many are done. */
export const foldedSummary = (t: Topic) =>
  [isAnswered(t) ? replyLine(t) : firstOf('for you', openAsks(t).map(a => a.step)), firstOf('next', t.next), t.history.length > 0 ? `${t.history.length} done` : null]
    .filter(Boolean)
    .join(' · ')

/** The closed row: the topic last changed, on one line; a click opens the list. */
export const drawLine = ({ Box, Text, Button }: Elements, topics: readonly Topic[], cols: number, open: () => void) => {
  const t = topicLineText(topics)
  if (!t) return null
  return (
    // The mark in its own column, so that a wrapped line keeps its indent.
    <Box flexDirection="row" width={cols}>
      <Box flexShrink={0} width={2}>
        <Text color={t.color}>{t.mark}</Text>
      </Box>
      <Box flexGrow={1} flexShrink={1}>
        <Button key="topics-open" plain onPress={open}>
          <Text wrap="wrap">
            <Text bold color={INK}>
              {t.label}
            </Text>
            <Text color={DIM}>{t.rest}</Text>
          </Text>
        </Button>
      </Box>
    </Box>
  )
}

export type ListActs = {
  close: () => void
  fold: (label: string) => void
  /** `ask` null: about the whole topic. */
  reply: (label: string, ask: TopicAsk | null) => void
  type: (text: string) => void
  send: (label: string, ask: TopicAsk | null, text: string) => void
}

const STEP_COLOR: Record<Step['kind'], string> = { done: DIM, current: BULLET, pending: INK, ask: YELLOW, reply: BULLET }

// `button` and `input` are a question's own, when it has them.
const drawStep = ({ Box, Text }: Elements, step: Step, key: string, button: unknown, input: unknown) => (
  <Box key={key} flexDirection="row">
    <Box flexShrink={0} width={5}>
      <Text color={STEP_COLOR[step.kind]}>{`  ${step.mark} `}</Text>
    </Box>
    <Box flexGrow={1} flexShrink={1} flexDirection="column">
      <Box flexDirection="row" flexWrap="wrap">
        <Text wrap="wrap" color={step.kind === 'done' ? DIM : INK} strikethrough={step.kind === 'done'} bold={step.kind === 'current'}>
          {step.text}
        </Text>
        {button && <Text>{'  '}</Text>}
        {button}
      </Box>
      {step.question !== undefined && (
        <Text wrap="wrap" color={YELLOW}>
          {step.question}
        </Text>
      )}
      {step.answer !== undefined && (
        <Text wrap="wrap" color={INK}>
          <Text color={STEP_COLOR.reply}>{`${STEP.reply} `}</Text>
          {step.answer}
        </Text>
      )}
      {input}
    </Box>
  </Box>
)

const drawTopic = (els: Elements, t: Topic, view: TopicsView, draft: string, isFirst: boolean, act: ListActs) => {
  const { Box, Text, Button, Input } = els
  const s = markOf(t)
  const isDone = !isOpen(t)
  const isFoldedNow = isFolded(t, view.folded)
  const summary = isFoldedNow ? foldedSummary(t) : ''
  const typed = view.replyTo?.label === t.label ? view.replyTo : null
  // Under its question; under the heading when that one is not drawn: the topic folded, or the question taken away by the agent.
  const typedAsk = isFoldedNow ? undefined : t.asks?.find(a => a.step === typed?.ask?.step)
  const input = typed && (
    <Input
      key={inputKey(typed.ask)}
      autoFocus
      value={draft}
      placeholder={`Your ${typed.ask ? 'answer' : 'reply'} (Esc or empty to cancel)`}
      submitLabel="send"
      onInput={act.type}
      onSubmit={(v: string) => act.send(t.label, typed.ask, v)}
    />
  )
  return (
    <Box key={`topic-${t.label}`} flexDirection="column" marginTop={isFirst ? 0 : 1}>
      <Box flexDirection="row">
        <Box flexShrink={0} width={2}>
          <Text color={s.color}>{s.mark}</Text>
        </Box>
        <Box flexGrow={1} flexShrink={1} flexDirection="row" flexWrap="wrap">
          {/* Title and level in the Button, so the pointer inverts them as one; the state stays outside it, dim. */}
          <Button key={`topic-fold-${t.label}`} plain dimColor={isDone} onPress={() => act.fold(t.label)}>
            <Text bold={!isDone} color={isDone ? DIM : INK}>
              {isDone ? t.label : `${t.label} `}
            </Text>
            {!isDone && <Text backgroundColor={PILL} color={INK}>{` ${capital(t.model)} · ${t.effort} `}</Text>}
          </Button>
          <Text color={DIM}>{` ${stateWord(t)}${summary ? ` · ${summary}` : ''}`}</Text>
          {!isDone && <Text> </Text>}
          {!isDone && (
            <Button key={`topic-reply-${t.label}`} plain dimColor onPress={() => act.reply(t.label, null)}>
              ↩ reply
            </Button>
          )}
        </Box>
      </Box>
      {input && !typedAsk && <Box paddingLeft={2}>{input}</Box>}
      {!isFoldedNow &&
        topicSteps(t).map((step, i) => {
          const ask = step.kind === 'ask' ? t.asks![i]! : null
          const button = ask && step.answer === undefined && (
            <Button key={`topic-answer-${t.label}-${i}`} plain dimColor onPress={() => act.reply(t.label, ask)}>
              ↩ answer
            </Button>
          )
          // A question keeps its place, and the keyboard in its input, when another one goes.
          const key = ask ? `ask-${ask.step}` : `step-${i}`
          return drawStep(els, step, `topic-${t.label}-${key}`, button, ask !== null && ask === typedAsk && input)
        })}
    </Box>
  )
}

/**
 * The whole register in a frame under its heading, open topics first, then
 * done ones; its ✕ closes it. No window of its own: past the band's room the
 * engine scrolls it. `draft` is what the open input holds.
 */
export const drawList = (els: Elements, topics: readonly Topic[], view: TopicsView, draft: string, cols: number, act: ListActs) => {
  const { Box, Text, Button } = els
  return (
    <Box flexDirection="column" width={cols} borderStyle="round" borderColor={FRAME} paddingX={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text>
          <Text color={BULLET}>● </Text>
          <Text bold color={INK}>
            Topics
          </Text>
        </Text>
        <Button key="topics-close" plain role="dismiss" onPress={act.close}>
          <Text color={DIM}>✕</Text>
        </Button>
      </Box>
      <Box flexDirection="column" marginTop={1}>
        {topicsOrder(topics).map((t, i) => drawTopic(els, t, view, draft, i === 0, act))}
      </Box>
    </Box>
  )
}
