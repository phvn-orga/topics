# topics

A Claude Code mod that keeps a register of the conversation's topics: what is under way, what is done, what remains. You see it in a row above the prompt, and you can reply to a topic, or answer one of its questions, from there.

## Install

```sh
claude plugin marketplace add phvn-orga/topics
claude plugin install topics@topics
```

## What it does

- Gives the main thread a `track_topics` tool. At the end of a turn that opened, advanced, paused or closed a piece of work, the agent updates the topics it changed: state, steps done, steps remaining, steps that wait for you with the question each asks, and the model and effort the remaining work calls for.
- Tells the agent to keep the register once per conversation, and again after a compaction, a rewind or a resume, with the labels of the open topics so it reuses them.
- Saves the register per conversation, so a resumed conversation finds it. Registers untouched for 30 days are purged.
- A topic is `active`, `awaiting` (waits for you), `waiting` (waits on something outside, such as CI or a review) or `done`. Active or waiting, a topic can ask you something too: it then reads `awaiting you`, and still says what it waits on outside. The register keeps at most 40 topics (the oldest done ones go first) and 60 steps per topic.
- Subagents cannot call the tool.

## The band row

Closed, the row shows the latest topic. Select it to open the list. Each topic has its state, its model and effort, its steps, and can be folded or unfolded. The steps that wait for you come first, marked `◇`, each with its question. The close button folds the list back.

## Replying to a topic

Each open topic has a reply button that opens an input (Esc or an empty reply cancels). The reply is sent as a prompt that starts a turn at once and names the topic it answers. A topic you replied to reads `answered`, with your text, until the agent has read the reply and updated the topic. An update made before that leaves it `answered`. The mod changes nothing else of a topic: the agent updates the register from what you said. A reply that is refused (by another mod, a settings hook or a Stop) is shown in the transcript with its text and the reason, unless what refused it already gave the text back. So is one the session closed on before the agent read it, when you resume the conversation.

### Answering one question

Each question a topic asks has its own answer button. The prompt names the question answered and those that still wait, so the agent knows which is which. The others stay open: the topic reads `awaiting you, 1 of 3 answered`, and `answered` once you have answered them all or replied to the whole topic. An answer is kept and given back as a reply is. A question is known by its step, which the agent keeps as it is while the question waits.

## Command

`/topics` prints the register as text. It takes no argument.

## Options

None.

## State it publishes

For other mods. The `register` and `refusedReply` keys and their shapes are stable; `view` and `conversation` belong to the mod. Types are in `plugin/types/index.d.ts`.

| Key | Content |
| --- | --- |
| `register` | The topics: `label`, `state`, `history`, `next`, `asks?`, `model`, `effort`, `waitingOn?`, `wait?`, `replies?`, `answers?`, `updatedAt` |
| `refusedReply` | The last reply that was refused, failed to send or was lost with a closed session, as `{ at, topic, text, answers?, reason }`; null once a later reply to that topic goes (for answers, once their questions are answered), or in another conversation |
| `view` | Whether the list is open, which topics are folded, the topic or the question a reply is typed for |
| `conversation` | Whether the agent was told, a pending re-tell, the head of the history used to detect compaction |

`replies` lists the person's replies the agent has yet to take into account, as `{ text, at, readAt }`, `readAt` null until the agent reads it. An open topic that has some is answered, whatever its `state`.

`answers` lists, in the same way, the person's answers to single questions, as `{ step, question, text, at, readAt }`. The question of `asks` with the same `step` is answered, the others still wait; the topic is answered once none waits. The list is empty without any: a topic that has no `answers` at all comes from a version that takes replies to the whole topic only.

`asks` lists the steps that wait for the person, as `{ step, question }`, apart from `next`, which holds the agent's own. `waitingOn` says in words what a `waiting` topic waits on, and `wait` says it by kind:

| `wait.kind` | Waits on | Other fields |
| --- | --- | --- |
| `ci`, `review` | The CI or the review of a pull request | `repo` (`owner/name`), `pr` |
| `agents` | The session's own subagents or workflows | |
| `run` | A run elsewhere | `url` |
| `approval` | A request filed with the [approvals](https://github.com/phvn-orga/approvals) mod. The topic moves on once it is answered. | `request` (its number) |
| `other` | Anything else | |

A `wait` the agent filled wrong is dropped and the words stay. Mods that must stay optional read `$.state` and follow it with a `state.set` hook, as auto-model does.

## API for other mods

`$.topics.reply({ topic, text })` sends the person's reply to a topic, with the same prompt as the reply button. `$.topics.reply({ topic, answers })` answers some of its questions in one prompt, each as `{ step, question, text }`. It answers `false`, and sends nothing, when no open topic has that label or a text is blank. The prompt starts a turn once the session is idle, and the call answers without waiting for it. A prompt refused after that (by another mod, a settings hook or a Stop) shows in the `refusedReply` state, with its `answers` when it had some.

## Known limits

- The register is drawn in the terminal band only. A session followed from a phone does not show it, and a reply cannot be typed there through the band. A prompt that names the topic works.
- Compaction is detected from the engine's `session.compact` event when available, otherwise by comparing the history's first message at each prompt and each end of a main-thread turn.
- No Windows run by hand: Windows is covered by the CI matrix.

## License

MIT
