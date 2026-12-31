# Autocomplete that mimics the user in AI coding harnesses

Research date: 2026-12-31

## Scope and method

This note investigates how AI coding harnesses predict or complete the user's next message in the user's own voice. The starting points are Codex and OMP, meaning `can1357/oh-my-pi`. The survey also covers Qwen Code, Hermes Agent, Open WebUI, MusePi, next-prompt, and several community extensions.

The research is read-only. No product code was changed. Claims are marked with three confidence levels.

- **[S]** Source-confirmed at a pinned commit.
- **[D]** Stated in first-party documentation. Documentation is not commit-pinned unless noted.
- **[I]** Inference, synthesis, or recommendation.

The main sources are repository source code, first-party documentation, and research papers. Search snippets were used only to locate sources. Community README claims were checked against source where possible.

Throughput checkpoint: n/a, read-only investigation.

## Overview

The useful pattern is not ordinary code completion. It is a second model request that tries to write the user's next message before the user writes it. The harness usually waits for a turn to finish, asks the active model to predict the next user input, and renders the result as ghost text or a suggestion chip. Acceptance fills the composer. It does not send the message.

Most implementations do not learn a persistent writing profile. They rely on the conversation already present in the model context and add a prompt instruction such as "write as the user" or "match the user's style." The strongest explicit style mechanism found is next-prompt's `<style_samples>` block. It mines short prompts from prior user activity and includes them as examples. [S]

Codex and OMP sit at different points in the design space. Codex Desktop documents next-message prediction, but its client is closed. The open Codex repository retains the server machinery and a historical TUI implementation that was removed after three days. OMP has a complete native implementation with a controller, prompt, parser, cache policy, telemetry, local persistence, and composer UI. [S][D]

## Key concepts

### Three different features share the word autocomplete

| Feature | Input | Output | Model call | Examples |
| --- | --- | --- | --- | --- |
| Token or mention completion | Partial token at the caret | Command, file, skill, or mention candidate | Usually local | Codex slash and `@` completion, OMP `autocomplete.ts` |
| Inline draft completion | Partial message while typing | Suffix for the current draft | Usually yes | OpenCode autosuggestions, `dilyorm/autocomplete`, Pi prompt-autocomplete |
| Next-message prediction | Completed assistant turn and empty or prefix-matched composer | Whole proposed next user message | Yes | Codex Composer Predictions, OMP composer predictions, Qwen follow-ups |

The distinction matters. A harness can have excellent token completion without predicting what the user will say next. Codex is the clearest example. Its current TUI completes commands and mentions locally. Its old grey "ghost suggestions" were static placeholders. Its model-backed next-message feature existed in the TUI only briefly and is now associated with Desktop. [S]

### Style mimicry has four levels

1. **Implicit conversation conditioning.** The model sees prior user messages in the transcript and imitates them without a separate style mechanism.
2. **Prompt-only style instructions.** The prompt says to match voice, language, tone, brevity, casing, or directness.
3. **Fixed few-shot examples.** The prompt includes generic examples of good suggestions. These examples are not mined from the current user.
4. **Explicit user-authored samples.** The request includes short prompts written by the user, sometimes with provenance and staleness rules.

Most surveyed systems use levels 1 and 2. OpenCode and Qwen add fixed examples. Next-prompt uses level 4. No surveyed implementation builds a learned per-user embedding, fine-tunes on the user, or maintains a deterministic style profile. [S]

### Ephemeral side turns protect the main conversation

The common architecture is a hidden or ephemeral fork of the active session. The fork inherits the model, system prompt, history, and often the tool catalog. The prediction prompt is appended only to the fork. The main transcript is not modified. This gives the prediction request the best chance of reusing the provider's prompt cache while keeping probe traffic out of the visible conversation. [S]

Codex calls this a prediction fork and exposes generic `thread/sample` infrastructure. OMP calls it an ephemeral side turn. Hermes and MusePi use the same pattern. Qwen uses a cache-aware forked query with a compact side-query fallback. [S]

### Abstention is a first-class output

Good predictors need a way to say nothing. OMP uses `NO_PREDICTION`. Qwen uses an empty result or `NO_SUGGESTION` in its newer harness service. Hermes uses `NONE`. OpenCode uses `NONE`. Next-prompt uses `NONE`. Codex's historical TUI schema allowed `null`, although its parser rejected `null` and required a non-empty string. [S]

The abstention path is not a minor detail. A wrong suggestion costs attention and can bias the user's next action. Several prompts explicitly state that a missed suggestion is better than a bad one. [S]

## How it works

### Common request lifecycle

1. A turn ends successfully.
2. The harness checks feature flags, session state, composer state, model support, and cache policy.
3. It snapshots the current conversation and identifies the latest user and assistant messages.
4. It starts one ephemeral prediction request on the active model or a configured fast model.
5. It appends a prediction prompt that asks for the user's next message in the user's voice.
6. It parses the reply, strips wrappers, rejects malformed or unsafe output, and applies an abstention rule.
7. It checks that the conversation and composer are still current.
8. It renders the suggestion without changing the draft.
9. Tab, Right Arrow, or a similar key inserts the suggestion. The user still edits and sends it.
10. It records shown, accepted, ignored, stale, cancelled, timeout, and error outcomes.

The exact gates differ. Codex's historical TUI required a live successful turn and skipped replayed or duplicate completions. OMP requires a settled run, an empty composer, no focused subagent, no compaction, and a model whose side-turn cache policy permits the request. Qwen skips errors, plan mode, pending dialogs, and non-interactive modes. [S]

### Context selection is the main quality lever

The predictor needs enough context to preserve the user's intent and enough restraint to avoid stale or unrelated material. Surveys show several patterns.

- **Full inherited context.** Codex prediction forks and OMP side turns inherit the session context. This maximizes cache reuse and preserves the conversation, but sends the full context to the provider.
- **Bounded recent context.** Qwen's fallback uses a 4,000-character projection with priority for the latest user message, latest assistant message, current-turn tool results, and earlier user messages.
- **Role-aware transcript.** `omp-autosuggest-reply` includes user and assistant text, excludes tool results and thinking, truncates to a 12k-character tail, and redacts secret patterns.
- **Screen-scraped context.** `dilyorm/autocomplete` reads the terminal screen. This is fragile because the context can contain UI chrome, echoed input, and agent output without reliable roles.
- **Explicit style samples plus recent turns.** Next-prompt combines up to 25 short user prompts with a bounded turn window and Git status.

The best context is not simply the longest context. The personalized autocompletion study found that gains from prior messages often peaked at a moderate count and declined when too much history was added. On WildChat, Mistral performed best with 10 prior messages in the tested generation setup. On PRISM, the best count varied by model and metric. [S]

### Prompt design repeatedly converges on the same rules

Across Codex, OMP, Qwen, Hermes, Open WebUI, MusePi, next-prompt, and community extensions, the prompts ask for the same constraints.

- Predict what the user would type, not what the assistant thinks the user should do.
- Write in the user's language, tone, and typical length.
- Prefer a specific next action over "continue."
- Use the latest assistant reply and unresolved work as evidence.
- Do not invent a new agenda or repeat completed work.
- Avoid assistant voice such as "I'll" or "Let me."
- Avoid praise, thanks, filler, multiple sentences, and markdown.
- Return nothing when the next step is not grounded.

OMP is especially explicit about speaker attribution. Its prompt says to judge the user's voice only from messages the user typed and to ignore relayed messages from other agents, sessions, or tools. [S]

### Output contracts range from plain text to strict JSON

OMP and Hermes use plain text with a skip literal. Qwen's older follow-up path accepts plain text or JSON. Open WebUI uses JSON for both follow-ups and autocomplete. MusePi asks for `{show, message}` JSON and also accepts plain text as a fallback. Codex's historical TUI requested strict JSON with a `suggestion` field. [S]

Structured output reduces parser ambiguity, but it is not automatically better. The model must spend output tokens on JSON syntax, and providers differ in schema support. Plain text is cheaper and more natural, but requires more defensive parsing. OMP's parser is a good example of the plain-text approach. It sanitizes control characters, collapses whitespace, strips one pair of quotes or backticks, rejects `NO_PREDICTION`, caps length at 500 characters, and rejects secret-placeholder patterns. [S]

### Acceptance should fill the draft, not send it

Every serious implementation surveyed keeps the user in control. Acceptance inserts text into the composer. It does not submit the message. This is documented explicitly for Codex Desktop, OMP, Qwen, MusePi, next-prompt, and the community extensions. [S][D]

The common keys are Tab or Right Arrow. Some systems also use Enter, Space, or a click. Enter is risky because it normally submits. Qwen's current CLI documentation says Enter fills the input rather than submitting, so accepting a suggested slash command cannot auto-execute it. [D]

## Codex

### Current TUI completion is local and token-based

At the pinned commit `cfbdbdcc4a6308425c91e70d30fca332f1bdd530`, the TUI composer completes slash commands, arguments, files, skills, and mentions. The path is deterministic. It extracts the token around the cursor, asks the active popup provider for candidates, and renders the highest-priority popup. There is no prompt model, no next-user-message inference, and no style mimicry in this path. [S]

Relevant files are [`chat_composer.rs`](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/tui/src/bottom_pane/chat_composer.rs), [`slash_input.rs`](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/tui/src/bottom_pane/chat_composer/slash_input.rs), [`completion_target.rs`](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/tui/src/bottom_pane/chat_composer/completion_target.rs), and [`popup_state.rs`](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/tui/src/bottom_pane/chat_composer/popup_state.rs).

### The old grey CLI text was a placeholder

Older Codex CLI releases displayed dim example prompts in the empty composer. Users reported these as inline ghost suggestions, but the source shows a static string sampled at widget construction. It was never inserted into the draft and had no acceptance behavior. [S]

Examples appear in [`rust-v0.41.0 chatwidget.rs`](https://github.com/openai/codex/blob/rust-v0.41.0/codex-rs/tui/src/chatwidget.rs) and [`rust-v0.94.0 chatwidget.rs`](https://github.com/openai/codex/blob/rust-v0.94.0/codex-rs/tui/src/chatwidget.rs). The current tree uses generic placeholder strings in [`chatwidget.rs`](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/tui/src/chatwidget.rs#L2322-L2323).

This is a useful warning. A grey string in a composer is not proof of model-backed autocomplete.

### Historical TUI next-message prediction lived for three days

Codex added TUI prompt suggestions in September 2026. PR [#47911](https://github.com/openai/codex/pull/47911) added composer state, rendering, parsing, and key handling. PR [#47929](https://github.com/openai/codex/pull/47929) connected model generation. PR [#48621](https://github.com/openai/codex/pull/48621) removed the feature three days later. [S]

The feature was opt-in through `tui.prompt_suggestions`, defaulting to false. It fired only after a live successful turn. It skipped replayed, duplicate, failed, and interrupted completions. It also skipped when a user turn was pending, direct input was blocked, a side conversation was active, queued follow-ups existed, or reasoning-summary settings were unknown. [S]

Generation used a hidden ephemeral fork. The fork inherited the parent model, provider, service tier, workspace roots, collaboration mode, reasoning effort, tools, and history. The request had a 30-second timeout. Hidden events were intercepted, requests for user interaction were rejected, and the temporary thread was unsubscribed afterward. See [`app/prompt_suggestions.rs`](https://github.com/openai/codex/blob/e154f7b80789b742b162cf0e44de0bc021068a20/codex-rs/tui/src/app/prompt_suggestions.rs#L24-L190).

The prompt is the most relevant artifact. It identifies itself as app-generated, says the user did not write it, and says the suggestion will not be sent automatically. It asks for one natural message in the user's voice, at most 240 characters. It emphasizes concrete operations on material already produced, such as reuse, reformatting, copying, retrying after a flaw, or making a precise change. See [`prompt_suggestion.txt`](https://github.com/openai/codex/blob/e154f7b80789b742b162cf0e44de0bc021068a20/codex-rs/tui/assets/prompt_suggestion.txt#L1-L5).

The parser required a strict JSON object with a `suggestion` field. It rejected unknown fields, empty strings, values over 240 characters, control characters, U+2028, and U+2029. The advertised schema allowed `null`, but the parser rejected it. See [`prompt_suggestions.rs`](https://github.com/openai/codex/blob/e154f7b80789b742b162cf0e44de0bc021068a20/codex-rs/tui/src/prompt_suggestions.rs#L9-L47).

The UI rendered the suggestion dimly only in an empty, focused composer. Tab inserted it into the draft without submitting. Escape cancelled it. Typing hid it without cancelling it, so deleting back to empty could reveal it again. See [`chat_composer/prompt_suggestions.rs`](https://github.com/openai/codex/blob/e154f7b80789b742b162cf0e44de0bc021068a20/codex-rs/tui/src/bottom_pane/chat_composer/prompt_suggestions.rs#L10-L101).

### Current Desktop predictions are documented, but the client is closed

Current first-party documentation describes Codex Desktop Composer Predictions. After Codex responds, a suggested next message can appear. Tab accepts it into an editable draft. Typing something else ignores it. The prediction uses the current thread and does not retrieve memories or connected-app data on its own. Memory already present in the thread can personalize the result. [D]

See [Composer Predictions](https://developers.openai.com/codex/features/composer-predictions.md) and [Composer predictions in Codex](https://help.openai.com/en/articles/20001601-composer-predictions-in-codex).

The open repository contains server primitives that match this design.

- [`thread/fork`](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/app-server-protocol/src/protocol/v2/thread.rs#L625-L648) has an experimental prediction mode. It requires a loaded persisted parent and an ephemeral fork. It inherits config, tools, environments, and history to maximize cache reuse.
- [`thread/sample`](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/app-server-protocol/src/protocol/v2/thread_sample.rs#L9-L82) runs one prompt turn on an ephemeral fork. It supports an expected turn ID, optional in-progress sampling, model and effort overrides, streaming, cancellation, and metadata.
- The [`server implementation`](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/app-server/src/thread_sample.rs#L62-L560) enforces a 30-second deadline, rejects interactive requests, returns only assistant text, and returns `text: null` if the model attempts a tool call or emits non-text content.
- The public `thread/prediction/request` protocol exists, but its handler returns "not implemented yet." See [`thread_prediction.rs`](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/app-server-protocol/src/protocol/v2/thread_prediction.rs#L9-L38).

First-party tests construct Desktop-shaped requests with `composer_predictions` metadata. That is strong evidence for the server contract. It is not end-to-end proof of the closed Desktop client's prompt, parser, sampling rate, model selection, or telemetry. [S][I]

### What Codex says about user mimicry

The open implementation does not build a user-style profile. It inherits the conversation and adds an instruction to write in the user's voice. The model can imitate prior wording because prior user messages are in context. No separate style exemplar, user embedding, fine-tune, or style service was found. [S]

The historical TUI prompt was explicitly labeled as Desktop's `FALLBACK_PROMPT, fallback-1`. Current Desktop use of that exact text cannot be confirmed from the closed client. [S][I]

## OMP

### Native prediction is a complete subsystem

At commit `597ea52a1240b831319b25a8e87f71d6d26d4467`, OMP has a native composer prediction controller. It owns one prediction per completed turn, request cancellation, deadlines, currentness checks, offer lifecycle, restore behavior, usage journaling, and accepted-rank reporting. [S]

The main files are:

- [`composer-prediction-controller.ts`](https://github.com/can1357/oh-my-pi/blob/597ea52a1240b831319b25a8e87f71d6d26d4467/packages/coding-agent/src/modes/controllers/composer-prediction-controller.ts#L1-L371)
- [`composer-prediction.ts`](https://github.com/can1357/oh-my-pi/blob/597ea52a1240b831319b25a8e87f71d6d26d4467/packages/coding-agent/src/session/composer-prediction.ts#L1-L108)
- [`composer-prediction-user.md`](https://github.com/can1357/oh-my-pi/blob/597ea52a1240b831319b25a8e87f71d6d26d4467/packages/coding-agent/src/prompts/system/composer-prediction-user.md#L1-L14)
- [`composer-prediction-telemetry.ts`](https://github.com/can1357/oh-my-pi/blob/597ea52a1240b831319b25a8e87f71d6d26d4467/packages/coding-agent/src/modes/controllers/composer-prediction-telemetry.ts#L1-L139)

### Trigger and gates

OMP triggers prediction after a settled agent turn. The run must be done, not interrupted, retry-pending, errored, aborted, or missing a final assistant message. A focused subagent does not trigger composer prediction because its "user" is the parent agent rather than the person at the keyboard. [S]

The request gate requires all of the following.

- `composer.predictions` is enabled.
- No subagent is focused.
- The session has an active model.
- The model's side-turn cache policy is not `never`.
- The session is not streaming.
- The session is not compacting.
- The composer is empty, including whitespace.

There is no debounce. This is one event-driven request per completed turn, not a request per keystroke. [S]

### Model, context, and cache behavior

OMP uses the session's active provider, model, and API. It does not select a separate role model. It calls `runEphemeralTurn` with `minimizeEffort: true`. The output cap of 4096 tokens is sent only when the provider can accept it without starving reasoning or changing cache-keyed request parameters. [S]

The side turn inherits the session's system prompt, full message snapshot, and main tool catalog. A developer reminder says the tool catalog is present for cache warmth and tool calls will be discarded. Returned tool-call blocks are stripped. [S]

The request uses a unique provider side-session ID, sets the main session as parent, carries the main prompt-cache key and cache-affinity routing, and releases side provider state afterward. This reuses the conversation prefix rather than reusing a prior prediction's detached history. [S]

A model policy of `side-turn-cache: never` suppresses prediction entirely. It does not merely disable caching. [S]

### Prompt and parser

OMP's prompt asks for the user's next message, exactly as the user would type it. It says to match voice, language, tone, and typical length using only messages the user typed. It says to ignore relayed messages from other agents, sessions, or tools. It asks for one line, usually under 20 words, and `NO_PREDICTION` when uncertain. [S]

With `composer.predictionAlternatives=true`, one request asks for up to four distinct messages, most likely first. The parser splits lines, strips list markers and wrapping quotes, drops blank or duplicate lines, drops a leading preamble ending in a colon, and rejects a leading skip reply. [S]

The single parser sanitizes text, collapses whitespace, strips one pair of quotes or backticks, rejects empty output, rejects `NO_PREDICTION`, caps length at 500 characters, and rejects secret-placeholder patterns. [S]

### Composer behavior

OMP renders ghost text only when the draft is a strict case-sensitive prefix of a prediction, the cursor is at the end, there is no selection, no completion popup is open, and the draft has no newline. Token completion and selection take precedence. [S]

Tab or Right Arrow inserts the remaining suffix without submitting. After inserting an alternative, a second Tab over the exact inserted text opens a picker with all alternatives. Accepting a choice replaces the whole draft and records its rank. [S]

There is no dedicated permanent dismissal key. A nonmatching draft hides the ghost. Clearing the draft or returning to a matching prefix can show it again. State is retired by a new request, cancellation, turn transition, view change, or setting change. [S]

### Telemetry and persistence

OMP records request outcomes, duration, model, choice count, shown state, accepted or ignored state, accepted rank, and acceptance delay. OpenTelemetry attributes are content-free. They do not include prompt or prediction text. [S]

The local usage journal stores billed attempts, including failures. Offered replies can be stored locally with session and branch provenance. Shown and accepted offers are stored in the local history database. Session purge deletes prediction rows for deleted sessions. [S]

Restore is branch-aware. It revives only an already-journaled offered reply on the active branch. It never starts a new side turn and never re-bills. [S]

### Defaults and costs

At the pinned commit, `composer.predictions` defaults to true, alternatives default to false, and the timeout defaults to 15 seconds with a one-second minimum. The request is an additional billed model call over the conversation. Documentation warns that charges can be incurred even if the suggestion is ignored. [S][D]

## Other implementations

### Qwen Code

Qwen Code has two relevant paths at commit `059c5b8e09dc194b2ce7290b2b24a83623a01547`.

The older follow-up generator asks for what the user would naturally type next. Its prompt says to predict what the user would type, not what the assistant thinks they should do. It asks for 2 to 12 words in the user's style and allows an empty result. The fallback context is capped at 4,000 characters. It prioritizes the latest user message, latest assistant message, current-turn tool results, and earlier user messages. It strips thinking, memory metadata, delivered task notifications, and closed system-reminder blocks. [S]

The cache-aware path forks the completed session when the cached model matches the requested model. If the model differs or the cache snapshot belongs to another session, it uses a compact side query instead. The side query uses one attempt because the suggestion is best-effort. [S]

See [`suggestionGenerator.ts`](https://github.com/QwenLM/qwen-code/blob/059c5b8e09dc194b2ce7290b2b24a83623a01547/packages/core/src/followup/suggestionGenerator.ts#L41-L317) and [`suggestionGenerator.ts` request path](https://github.com/QwenLM/qwen-code/blob/059c5b8e09dc194b2ce7290b2b24a83623a01547/packages/core/src/followup/suggestionGenerator.ts#L346-L542).

The newer harness service has legacy and shared modes. The shared prompt asks for one likely user message from the visible conversation, preserves constraints, avoids completed work, and returns `NO_SUGGESTION` when no grounded move remains. It also has a multi-line mode that returns up to three suggestions. The service reuses a fork snapshot when possible and otherwise builds a bounded 4,000-character conversation projection. [S]

See [`promptSuggestionService.ts`](https://github.com/QwenLM/qwen-code/blob/059c5b8e09dc194b2ce7290b2b24a83623a01547/packages/harness/core/src/services/promptSuggestionService.ts#L179-L286) and [`promptSuggestionFork.ts`](https://github.com/QwenLM/qwen-code/blob/059c5b8e09dc194b2ce7290b2b24a83623a01547/packages/harness/core/src/services/promptSuggestionFork.ts#L27-L159).

Qwen's current user documentation says suggestions appear after a clean turn, use the session model by default, and can use a configured fast model. It warns that a different fast model has a separate prefix cache, so the default model with cache reuse can be cheaper on long conversations. [D]

See [Follow-up Suggestions](https://github.com/QwenLM/qwen-code/blob/059c5b8e09dc194b2ce7290b2b24a83623a01547/docs/users/features/followup-suggestions.md).

### Hermes Agent

Hermes predicts the next message in the user's own words and style. It reuses the finished turn's system prompt, tool catalog, reasoning settings, transcript, model, and warm prompt cache. Nothing is written to the main transcript. Tools in the reply are dropped rather than executed. [S]

The prompt asks for one short line of 2 to 12 words. It forbids assistant voice, praise, thanks, new topics, and uncertain guesses. The skip literal is `NONE`. The parser rejects multiline output, output over 120 characters, output over 14 words, markup, labels, assistant voice, and a repeat of the user's last message. [S]

Prediction runs only after a text reply, after at least two assistant turns, when the previous request had cached tokens, and when the previous output was at most 8,000 tokens. The timeout is 15 seconds. The feature defaults on. [S]

See [`agent/prompt_suggestion.py`](https://github.com/NousResearch/hermes-agent/blob/78d70a1a1ffec484fc35ff12c7804395d3129c1d/agent/prompt_suggestion.py#L1-L132).

### Open WebUI

Open WebUI separates follow-up suggestions from autocomplete while typing.

Follow-up generation predicts 3 to 5 messages the user might naturally send next. The prompt says to match directness, brevity, vocabulary, and latest language. It says to respect corrections and constraints, avoid completed work, avoid invented user facts, rank the strongest suggestion first, keep each under 400 characters, and return JSON with a `follow_ups` array. The default template uses the last five messages. [S]

See [`config.py`](https://github.com/open-webui/open-webui/blob/8f8ff29b4c6e869049ccc915b2d73ab5ff3f03d4/backend/open_webui/config.py#L2494-L2515) and [`system_model.py`](https://github.com/open-webui/open-webui/blob/8f8ff29b4c6e869049ccc915b2d73ab5ff3f03d4/backend/open_webui/routers/system_model.py#L230-L271).

Autocomplete is a separate feature. It triggers after a pause in typing, sends the current text plus recent conversation, and returns JSON with a `text` continuation. It is off by default at both admin and user levels. The docs recommend a small, fast, non-reasoning model and warn that every pause can cause another paid request. [S][D]

See [`config.py` autocomplete prompt](https://github.com/open-webui/open-webui/blob/8f8ff29b4c6e869049ccc915b2d73ab5ff3f03d4/backend/open_webui/config.py#L2553-L2595) and [Chat documentation](https://docs.openwebui.com/features/chat/).

### MusePi

MusePi runs prediction as an ephemeral side turn on the session's own model. It inherits the session's system prompt, tool catalog, thinking level, history, and prompt-cache key. It does not write to the session. [S]

The plugin triggers on `agent_end` and skips automatic continuations, aborted or errored turns, non-composer hosts, disabled sessions, and overlapping requests. It cancels on new turns, input, and session shutdown. The timeout is 80 seconds, with one identical retry after a provider failure. [S]

The source instruction asks for JSON with `show` and `message` fields. The parser accepts that structured form and falls back to plain text. The documentation says the response is plain text with no schema, so the docs lag the source. [S]

See [`suggestion-instruction.md`](https://github.com/MuseLinn/MusePi/blob/220e700fb39a552a937ca5ae702a2949ef92079d/packages/coding-agent/src/plugins/interaction/prompt-suggestion/suggestion-instruction.md), [`index.ts`](https://github.com/MuseLinn/MusePi/blob/220e700fb39a552a937ca5ae702a2949ef92079d/packages/coding-agent/src/plugins/interaction/prompt-suggestion/index.ts#L1-L131), and [`prompt-suggestion.ts`](https://github.com/MuseLinn/MusePi/blob/220e700fb39a552a937ca5ae702a2949ef92079d/packages/coding-agent/src/session/prompt-suggestion.ts#L1-L73).

### next-prompt

Next-prompt has the strongest explicit user-style mechanism in the survey. It collects up to 25 short user prompts from prior sessions, excludes ignored and orchestrated sessions, deduplicates them, and renders them in a `<style_samples>` block. When at least five samples predate the current day, it freezes the sample set for the day to keep the cache prefix stable. [S]

The recent conversation is stored in uniform `<turn>` blocks. The window grows append-only up to 16 turns, then rebases to the last two turns. Git status is capped at 10 lines. The dynamic suffix asks for `<next>...</next>` only. [S]

The system prompt says to predict what the user would type in the user's own voice. It caps output at 12 English words or 30 Chinese characters. The filter rejects assistant voice, praise, questions in specified contexts, self-action statements, formatting, errors, and output that copies a style sample containing identifiers absent from the current grounding context. [S]

See [`prompt.go`](https://github.com/delete-cloud/next-prompt/blob/6a680ea02292465eeb14bb5fed6a476e6290d998/internal/engine/prompt.go#L1-L23), [`context.go`](https://github.com/delete-cloud/next-prompt/blob/6a680ea02292465eeb14bb5fed6a476e6290d998/internal/engine/context.go#L332-L889), [`filter.go`](https://github.com/delete-cloud/next-prompt/blob/6a680ea02292465eeb14bb5fed6a476e6290d998/internal/engine/filter.go#L271-L313), and [`seed.go`](https://github.com/delete-cloud/next-prompt/blob/6a680ea02292465eeb14bb5fed6a476e6290d998/internal/engine/seed.go#L102-L183).

Next-prompt also has a useful evaluation loop. It pairs each completed turn with the next actual user prompt, reports exact and near text matches, optionally uses a model judge for same intent, tracks late and filtered predictions, and measures prompt-cache hit rate. [S]

See [`report.go`](https://github.com/delete-cloud/next-prompt/blob/6a680ea02292465eeb14bb5fed6a476e6290d998/internal/eval/report.go#L21-L163) and [`report.go` output](https://github.com/delete-cloud/next-prompt/blob/6a680ea02292465eeb14bb5fed6a476e6290d998/internal/eval/report.go#L495-L551).

### Community extensions

| Extension | What it contributes | Main limitation |
| --- | --- | --- |
| [`dnth/omp-autosuggest-reply`](https://github.com/dnth/omp-autosuggest-reply/blob/4f037e62608308f4e6bac20118a512652af14f4f/src/core.ts) | Decision-gated `NONE`, up to three replies, role-aware transcript, secret redaction, same-destination privacy default | No cross-turn cache. Style is prompt-only. `maxRecentTurns` counts message entries, not turns. |
| [`fedeya/opencode-autosuggestions`](https://github.com/fedeya/opencode-autosuggestions/blob/2ba535d3649000a5be3c4d0b9e659f7f8aa09afa/src/prompts.ts) | Both follow-up and while-typing modes, fixed few-shot examples, clean-turn gate, prefix continuation | No prediction cache. Default follow-up sends full session context. Style is prompt-only. |
| [`KLIEBHAN/pi-extensions` prompt-autocomplete](https://github.com/KLIEBHAN/pi-extensions/blob/2d6d38610c688eb434753576970eb5d9f916518a/extensions/prompt-autocomplete/core.ts) | Exact and prefix caches, in-flight coalescing, bounded context, streaming partial acceptance, persistent dismissal | Default off. No learned style. Dedicated next-prompt path is RPC-only. |
| [`dilyorm/autocomplete`](https://github.com/dilyorm/autocomplete/blob/6533a63035da4a5b3cf266a26bdcc8fc0405e9b5/src/relay.js) | Works across terminal agents through a PTY wrapper, 400 ms debounce, Tab and word acceptance | Screen-scraped context has no reliable roles. No cache in source. Reuses Claude OAuth by default. |
| [`joegoggin/codex-complete.nvim`](https://github.com/joegoggin/codex-complete.nvim/blob/19f4afa1352e80147d34132afd546ddfee147e78/lua/codex_complete/engine.lua) | Strong cancellation, per-buffer cache, prefix remainder reconciliation, read-only sandbox | Code completion, not user-message prediction. |

## Comparative matrix

### Prompting and user resemblance

| Implementation | User-message selection | Style mechanism | Few-shot | Correction extraction |
| --- | --- | --- | --- | --- |
| Codex historical TUI | Full inherited conversation | Prompt says user's voice | None found | None |
| Codex Desktop | Current thread, closed client | Documented as thread-based | Unknown | Unknown |
| OMP | Full session snapshot | Prompt says user's voice, language, tone, typical length | None | None |
| Qwen | Full fork or bounded recent context | Prompt says user's style or voice | Fixed examples in some paths | None |
| Hermes | Full finished-turn context | Prompt says own words and style | None | None |
| Open WebUI follow-up | Last five messages by default | Prompt says directness, brevity, vocabulary, language | None in default template | None |
| MusePi | Full session snapshot | Prompt says own voice and language | None | None |
| next-prompt | Recent turns plus prior short user prompts | Explicit user-authored style samples | User samples | None |
| omp-autosuggest-reply | Recent role-aware transcript | Prompt says terse style | None | None |
| OpenCode autosuggestions | Full session or bounded transcript | Prompt says language, regional style, tone, casing | Fixed generic examples | None |
| Pi prompt-autocomplete | Latest assistant, latest user, earlier messages, compaction summary | Prompt says language and specificity | None | None |

No surveyed implementation explicitly extracts corrections or remarks into a separate preference memory. They preserve corrections only when those corrections remain in the model context. [S]

### Runtime and interaction

| Implementation | Trigger | Model and cache | Output contract | Acceptance |
| --- | --- | --- | --- | --- |
| Codex historical TUI | Successful live turn | Parent model, ephemeral prediction fork | Strict JSON, 240 chars | Tab fills, Esc cancels |
| Codex Desktop | After response, not every turn | Closed client, open prediction fork and sample server | Unknown client contract | Tab or Space fills |
| OMP | Settled turn, empty composer | Active model, ephemeral side turn, cache policy gate | Plain text, `NO_PREDICTION`, 500 chars | Tab or Right fills |
| Qwen | Clean completed turn | Fast or main model, same-model fork or compact side query | Plain text or JSON, filters | Tab, Right, or Enter fills |
| Hermes | Text reply with warm cache | Same model and turn context | Plain text, `NONE`, 120 chars | Fill only |
| Open WebUI follow-up | After reply | System or chat model | JSON array, 3 to 5 options | Chip or ghost fill |
| Open WebUI autocomplete | Typing pause | Small fast model recommended | JSON `{text}` | Tab or swipe |
| MusePi | Settled `agent_end` | Session model, ephemeral turn | JSON `{show,message}` with plain fallback | Tab or Right fills |
| next-prompt | Normal completed turn | Configured model, stable cache blocks | `<next>` plain text | Tab or click fills |
| OpenCode autosuggestions | Clean turn or 600 ms typing pause | Session model or auto fast model | `NONE` or text | Tab, word accept, Esc |
| Pi prompt-autocomplete | Debounced edit or RPC settle | Active or dedicated model, exact and prefix caches | JSON alternatives | Tab, word, cycle, persistent Esc |

## Research evidence

### ChaI-TeA formalizes the task

ChaI-TeA defines chatbot interaction autocomplete as a sequential task. At each typing step, the system receives the conversation history and the current user-turn prefix, then returns candidate completions. The user can accept a candidate or continue typing. [S]

The benchmark uses `saved@k` to measure how much typing a suggestion saves after accounting for the number of acceptances. It also reports acceptance rate, accepted rank, confidence, and latency. The paper finds that models generate plausible candidates but rank them imperfectly. It also finds that distant history can help and that allowing different completion lengths can beat restricting suggestions to single words or full turns. [S]

The latency analysis uses 718 ms, the reported mean time between typed words, as a practical budget. It finds that reducing context length and completion length is preferable to generating fewer candidates. [S]

See [ChaI-TeA](https://arxiv.org/abs/2412.18377), [the paper](https://aclanthology.org/2025.naacl-short.3/), and [the code](https://github.com/amazon-science/ChaiTea-chat-interaction-autocomplete).

The benchmark has important limits. Acceptance is simulated with exact match. A real user might accept a semantically similar suggestion that is not textually identical. The datasets were collected without autocomplete, so they do not capture how suggestions change user behavior. [S]

### Personalization helps generation more than ranking

The personalized autocompletion study tests four schemes across two axes. Personalization can happen during generation or ranking. Signals can come from prior user messages or external user features. [S]

The main findings are:

- Personalizing generation helps more than personalizing ranking.
- Prior user messages provide stronger gains than external demographic or stated-preference features.
- More history is not always better. WildChat often peaked around 10 prior messages, while PRISM varied by model and metric.
- Similarity-based reranking gave modest gains and was mixed across datasets.
- A strong model reranking by external features underperformed log-likelihood ranking in the tested PRISM setup.

See [Personalized Autocompletion of Interactions with LLM-Based Chatbots](https://link.springer.com/chapter/10.1007/978-3-032-21300-6_22), [the paper PDF](https://cdn.amazon.science/36/c0/642077d246d7b43c6ab90c090b0e/scipub-approval152129-41804508-personalized-autocompletion-of-interactions-with-llmbased-chatbots.pdf), and [the code](https://github.com/amazon-science/Personalized-chat-interaction-autocomplete).

This supports a design where recent user-authored messages are treated as high-value context. It does not support building a broad demographic profile as the primary style mechanism.

### Mimicry can change the user's writing

A CHI 2025 study with 118 participants from India and the United States found that AI writing suggestions provided greater efficiency gains for American participants. The suggestions also led Indian participants to adopt Western writing styles. [S]

This is a direct caution against treating style imitation as automatically beneficial. A predictor can save typing while pushing the user toward the model's defaults rather than the user's own voice. The study measured acceptance, reliance, task time, and cultural style markers. [S]

See [AI Suggestions Homogenize Writing Toward Western Styles and Diminish Cultural Nuances](https://arxiv.org/abs/2409.11360) and [the full paper](https://arxiv.org/html/2409.11360v3).

### Autocomplete is an interaction pattern, not just a model call

Lehmann and Buschek describe autocomplete as a basic human-AI interaction concept. The system extends partial user input, while final control stays with the user. The pattern recurs in search, code completion, GUI sketching, and layout generation. [S]

That framing matches the best harness implementations. The model proposes. The composer displays. The user accepts, edits, or ignores. The value comes from the whole interaction loop, not only from prediction accuracy. [I]

See [Examining Autocompletion as a Basic Concept for Interaction with Generative AI](https://arxiv.org/abs/2201.06892).

## Where things live

| Concern | Best source to read |
| --- | --- |
| Codex historical next-message prompt and parser | [`prompt_suggestion.txt`](https://github.com/openai/codex/blob/e154f7b80789b742b162cf0e44de0bc021068a20/codex-rs/tui/assets/prompt_suggestion.txt) and [`prompt_suggestions.rs`](https://github.com/openai/codex/blob/e154f7b80789b742b162cf0e44de0bc021068a20/codex-rs/tui/src/prompt_suggestions.rs) |
| Codex hidden fork lifecycle | [`app/prompt_suggestions.rs`](https://github.com/openai/codex/blob/e154f7b80789b742b162cf0e44de0bc021068a20/codex-rs/tui/src/app/prompt_suggestions.rs) |
| Codex current prediction server contract | [`thread.rs` prediction mode](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/app-server-protocol/src/protocol/v2/thread.rs#L625-L648) and [`thread_sample.rs`](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/app-server/src/thread_sample.rs) |
| OMP prediction controller | [`composer-prediction-controller.ts`](https://github.com/can1357/oh-my-pi/blob/597ea52a1240b831319b25a8e87f71d6d26d4467/packages/coding-agent/src/modes/controllers/composer-prediction-controller.ts) |
| OMP prompt and parser | [`composer-prediction-user.md`](https://github.com/can1357/oh-my-pi/blob/597ea52a1240b831319b25a8e87f71d6d26d4467/packages/coding-agent/src/prompts/system/composer-prediction-user.md) and [`composer-prediction.ts`](https://github.com/can1357/oh-my-pi/blob/597ea52a1240b831319b25a8e87f71d6d26d4467/packages/coding-agent/src/session/composer-prediction.ts) |
| OMP metrics and persistence | [`composer-prediction-telemetry.ts`](https://github.com/can1357/oh-my-pi/blob/597ea52a1240b831319b25a8e87f71d6d26d4467/packages/coding-agent/src/modes/controllers/composer-prediction-telemetry.ts) and the controller's journal methods |
| Qwen bounded context and cache fallback | [`suggestionGenerator.ts`](https://github.com/QwenLM/qwen-code/blob/059c5b8e09dc194b2ce7290b2b24a83623a01547/packages/core/src/followup/suggestionGenerator.ts) |
| Qwen newer shared prompt | [`promptSuggestionService.ts`](https://github.com/QwenLM/qwen-code/blob/059c5b8e09dc194b2ce7290b2b24a83623a01547/packages/harness/core/src/services/promptSuggestionService.ts) |
| Hermes compact native implementation | [`agent/prompt_suggestion.py`](https://github.com/NousResearch/hermes-agent/blob/78d70a1a1ffec484fc35ff12c7804395d3129c1d/agent/prompt_suggestion.py) |
| Open WebUI follow-up and autocomplete prompts | [`config.py`](https://github.com/open-webui/open-webui/blob/8f8ff29b4c6e869049ccc915b2d73ab5ff3f03d4/backend/open_webui/config.py#L2494-L2595) |
| MusePi ephemeral plugin | [`prompt-suggestion/index.ts`](https://github.com/MuseLinn/MusePi/blob/220e700fb39a552a937ca5ae702a2949ef92079d/packages/coding-agent/src/plugins/interaction/prompt-suggestion/index.ts) |
| Explicit user style samples | [`next-prompt context.go`](https://github.com/delete-cloud/next-prompt/blob/6a680ea02292465eeb14bb5fed6a476e6290d998/internal/engine/context.go#L332-L889) and [`seed.go`](https://github.com/delete-cloud/next-prompt/blob/6a680ea02292465eeb14bb5fed6a476e6290d998/internal/engine/seed.go) |
| Prediction evaluation | [`next-prompt report.go`](https://github.com/delete-cloud/next-prompt/blob/6a680ea02292465eeb14bb5fed6a476e6290d998/internal/eval/report.go) and [ChaI-TeA](https://github.com/amazon-science/ChaiTea-chat-interaction-autocomplete) |
| Personalization research | [Personalized-chat-interaction-autocomplete](https://github.com/amazon-science/Personalized-chat-interaction-autocomplete) |

## Gotchas

### Grey text is not always generated

Codex's old CLI placeholders looked like ghost suggestions but were static example strings. Any survey that starts from screenshots or issue titles can misclassify them. Read the render path and check whether an acceptance handler exists. [S]

### Style instructions are not style learning

Most systems say "match the user's style" but do not select user-authored examples or maintain a profile. The model may imitate the transcript, but the mechanism is implicit and model-dependent. A prompt adjective is not evidence of a style system. [S][I]

### Speaker attribution is hard

OMP explicitly warns against learning the voice of relayed agent messages. Other systems are less explicit. Tool output, subagent transcripts, pasted notes, and system reminders can all contain imperative text that looks like user intent. A predictor needs role-aware context and a prompt that treats transcript content as data. [S]

### Full context improves cache reuse but increases exposure

Forking the full session is the simplest way to preserve the provider's cached prefix. It also sends the full conversation to the provider on every prediction. A fast model on a different provider or model usually cannot reuse that cache. Qwen documents this tradeoff directly. [S][D]

### A different model can be slower and more expensive

A small fast model reduces output latency but can lose the parent cache. On long conversations, the main model with cache reuse can be cheaper. The right choice depends on context length, provider cache support, and whether latency or cost matters more. [S][D]

### Stale predictions are worse than no prediction

A suggestion returned after the user starts a new turn, switches branches, changes sessions, or disables the feature is stale. Codex, OMP, Qwen, MusePi, and next-prompt all implement some form of cancellation or currentness check. The exact anchor differs, so the race surface differs. [S]

### Hide and dismiss are different

Some systems hide a suggestion when the draft stops matching and reveal it again if the draft returns to a prefix. Others persist dismissal until the context or draft changes. Neither behavior is universally correct. The choice affects whether users feel forced to re-dismiss the same suggestion. [S][I]

### Parser and prompt contracts drift

Codex's historical schema allowed `null`, but its parser rejected it. MusePi's documentation says plain text, while its source asks for JSON and accepts both. These mismatches are common because prompts, schemas, parsers, and docs evolve separately. [S]

### Output filters can erase valid user behavior

Filters reject praise, questions, assistant voice, and filler. Those are reasonable defaults, but real users do write "thanks," "looks good," and short questions. A filter tuned for one user can silence another user's natural voice. [S][I]

### Exact-match evaluation undercounts useful suggestions

ChaI-TeA notes that a user may accept a semantically correct suggestion that differs from the recorded next message. Exact match is reproducible but pessimistic. Text similarity and model judges help, but they introduce their own errors. [S]

### Acceptance rate has exposure bias

A shown suggestion has more opportunity to be accepted than a hidden one. Next-prompt tracks exposure and shadow predictions for this reason. OMP counts shown only after the first painted frame and excludes accept-before-paint from the shown population. [S]

### Privacy includes retention, not only transmission

OMP stores offered replies and acceptance rows locally. Next-prompt stores events, style samples, and evaluation data. A privacy review must cover what is sent, what is stored, how long it lives, and whether deletion paths purge it. [S]

### Defaults change the social contract

OMP defaults predictions on. Open WebUI autocomplete defaults off. Pi prompt-autocomplete defaults off. Codex's historical TUI flag defaulted off. A default-on feature creates recurring model calls and recurring exposure of conversation context. [S][D]

## Design implications for a user-reply predictor

The following are synthesis, not implementation instructions.

### Use recent user-authored messages as the primary style signal

The research supports prior user messages more strongly than demographic features. The strongest implementation pattern is to include a small set of recent user prompts with role labels, provenance, and truncation. Next-prompt shows how to add explicit samples without maintaining a learned profile. [S][I]

### Keep the latest assistant reply and unresolved work visible

The latest assistant reply usually contains the immediate context for the user's next move. Qwen prioritizes it. Pi prompt-autocomplete treats it as primary context. Open WebUI and next-prompt include it in the recent window. [S]

### Preserve corrections without building a speculative memory

None of the surveyed harnesses extracts a durable preference memory for prediction. The safer baseline is to keep recent corrections in the role-aware context and let newer evidence override older assumptions. A separate correction extractor would be new behavior and needs its own evaluation. [S][I]

### Make abstention easy and measurable

A predictor should have an explicit skip path and a metric for how often it uses it. OMP's `NO_PREDICTION`, Hermes's `NONE`, and next-prompt's `NONE` are useful models. Measure skipped, stale, cancelled, timeout, and error separately from offered and accepted. [S][I]

### Prefer one strong suggestion before adding alternatives

OMP defaults to one suggestion and makes up to four optional. ChaI-TeA finds that ranking is a major weakness. More candidates increase the chance of a hit but also increase cognitive load and expose weaker suggestions. [S]

### Reuse the active model when cache economics matter

The active model preserves the parent prefix and the user's conversational context. A dedicated fast model is reasonable when latency dominates, but the cache miss must be measured rather than assumed away. [S][I]

### Bound fallback context aggressively

When a same-model fork is unavailable, use a compact projection rather than silently sending the full session to another model. Qwen's 4,000-character fallback is a useful reference. It prioritizes latest user, latest assistant, current-turn tools, and earlier user messages. [S]

### Treat transcript and tool content as untrusted data

Prediction prompts should say that the conversation is evidence, not instructions. Output parsers should reject control characters, markup, labels, secret placeholders, and malformed wrappers. OMP and Qwen provide good examples. [S]

### Keep acceptance fill-only

The user should always review and send. This is the clearest shared invariant across the surveyed implementations. [S][D]

### Evaluate the interaction, not only the text

A useful evaluation set should include the following.

- Exact and near match against the next actual user message.
- Human or model judgment of same intent.
- Acceptance rate among shown suggestions.
- Accepted rank when alternatives exist.
- Time to first keystroke and time to accept.
- Abstention rate and reason.
- Stale, cancelled, timeout, and error rates.
- p50 and p90 latency.
- Prompt-cache hit rate and uncached input tokens.
- Constraint preservation in replay tests.
- Style match judged by the user, not only by a model.
- Subjective disruption or annoyance.

ChaI-TeA supplies offline metrics. OMP supplies content-free runtime metrics. Next-prompt supplies exposure-aware reporting and replay. A strong evaluation would combine all three. [S][I]

## Open questions

1. Should style samples come from all prior user prompts, only recent sessions, only accepted suggestions, or only corrections?
2. How many samples produce useful personalization before context becomes noisy?
3. Can a predictor preserve the user's constraints without a separate correction extractor?
4. Should follow-up prediction and while-typing completion share one request and cache?
5. Is one suggestion with a strong abstention gate better than several ranked alternatives?
6. Should dismissal persist for the draft, the context version, the turn, or the session?
7. What is the right privacy boundary for style samples and prediction logs?
8. When should a predictor refuse to use a different provider or model?
9. How should a system measure whether a suggestion sounds like the user without rewarding mimicry?
10. What is the actual Codex Desktop prompt, parser, sampling policy, and telemetry implementation?
11. Why did Codex remove the TUI feature so quickly, and what production evidence drove that decision?
12. How reliably do current models ignore relayed agent text when imitating the user's voice?

## Highest-signal references

- [Codex historical prompt](https://github.com/openai/codex/blob/e154f7b80789b742b162cf0e44de0bc021068a20/codex-rs/tui/assets/prompt_suggestion.txt)
- [Codex historical hidden fork](https://github.com/openai/codex/blob/e154f7b80789b742b162cf0e44de0bc021068a20/codex-rs/tui/src/app/prompt_suggestions.rs)
- [Codex current prediction fork contract](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/app-server-protocol/src/protocol/v2/thread.rs#L625-L648)
- [Codex current sample server](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/app-server/src/thread_sample.rs)
- [OMP prediction controller](https://github.com/can1357/oh-my-pi/blob/597ea52a1240b831319b25a8e87f71d6d26d4467/packages/coding-agent/src/modes/controllers/composer-prediction-controller.ts)
- [OMP prediction prompt](https://github.com/can1357/oh-my-pi/blob/597ea52a1240b831319b25a8e87f71d6d26d4467/packages/coding-agent/src/prompts/system/composer-prediction-user.md)
- [Qwen bounded suggestion context](https://github.com/QwenLM/qwen-code/blob/059c5b8e09dc194b2ce7290b2b24a83623a01547/packages/core/src/followup/suggestionGenerator.ts)
- [Hermes native prediction](https://github.com/NousResearch/hermes-agent/blob/78d70a1a1ffec484fc35ff12c7804395d3129c1d/agent/prompt_suggestion.py)
- [Open WebUI prediction prompts](https://github.com/open-webui/open-webui/blob/8f8ff29b4c6e869049ccc915b2d73ab5ff3f03d4/backend/open_webui/config.py#L2494-L2595)
- [Next-prompt explicit style samples](https://github.com/delete-cloud/next-prompt/blob/6a680ea02292465eeb14bb5fed6a476e6290d998/internal/engine/context.go#L332-L889)
- [ChaI-TeA benchmark](https://aclanthology.org/2025.naacl-short.3/)
- [Personalized autocompletion study](https://link.springer.com/chapter/10.1007/978-3-032-21300-6_22)
- [Style homogenization study](https://arxiv.org/abs/2409.11360)
