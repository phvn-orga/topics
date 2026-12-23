# topics

A Claude Code mod that keeps a register of the conversation's topics: what is under way, what is done, what remains. You see it in a row above the prompt, and you can reply to a topic from there.

## Install

```sh
claude plugin marketplace add phvn-orga/topics
claude plugin install topics@topics
```

## What it does

- Gives the main thread a `track_topics` tool. At the end of a turn that opened, advanced, paused or closed a piece of work, the agent updates the topics it changed: state, steps done, steps remaining, and the model and effort the remaining work calls for.
- Tells the agent to keep the register once per conversation, and again after a compaction, a rewind or a resume, with the labels of the open topics so it reuses them.
- Saves the register per conversation, so a resumed conversation finds it. Registers untouched for 30 days are purged.
- A topic is `active`, `awaiting` (waits for you), `waiting` (waits on something outside, such as CI or a review) or `done`. The register keeps at most 40 topics (the oldest done ones go first) and 60 steps per topic.
- Subagents cannot call the tool.

## The band row

Closed, the row shows the latest topic. Select it to open the list. Each topic has its state, its model and effort, its steps, and can be folded or unfolded. The close button folds the list back.

## Replying to a topic

Each open topic has a reply button that opens an input (Esc or an empty reply cancels). The reply is sent as a prompt that starts a turn at once and names the topic it answers. The mod never edits a topic itself: the agent updates the register from what you said.

## Command

`/topics` prints the register as text. It takes no argument.

## Options

None.

## State it publishes

For other mods. The `register` key and the `Topic` shape are stable; `view` and `conversation` belong to the mod. Types are in `plugin/types/index.d.ts`.

| Key | Content |
| --- | --- |
| `register` | The topics: `label`, `state`, `history`, `next`, `model`, `effort`, `waitingOn?`, `updatedAt` |
| `view` | Whether the list is open, which topics are folded, the topic a reply is typed for |
| `conversation` | Whether the agent was told, a pending re-tell, the head of the history used to detect compaction |

Its noun is `$.topics`. It has no API yet: the reply API comes with orca-cockpit. Mods that must stay optional read `$.state` and follow it with a `state.set` hook, as auto-model does.

## Known limits

- The register is drawn in the terminal band only. A session followed from a phone does not show it, and a reply cannot be typed there through the band. A prompt that names the topic works.
- Compaction is detected from the engine's `session.compact` event when available, otherwise by comparing the history's first message at each prompt and each end of a main-thread turn.
- No Windows run by hand: Windows is covered by the CI matrix.

## License

MIT
