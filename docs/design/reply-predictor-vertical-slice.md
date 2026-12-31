# Reply predictor vertical slice

This package implements the default-off capture-to-Call slice and GhostEditor lifecycle described by Candidate A, with the requested grafts. The production installer captures eligible main requests, dispatches one prediction, and renders a controller-owned offer without mutating the Step session.

## Runtime contract

- The executable package is discovered through `package.json` under `pi.extensions`.
- The only setting is `getAgentDir()/reply-predictor.json`. Missing, malformed, unknown-key, and non-boolean values disable the feature.
- The production entry installs the real editor bridge and has no test prediction sink. Tests use deterministic sinks, and the real TUI tests drive the production installer without one.
- `before_provider_headers` is not observed. Transport uses only current auth resolved through `ModelRegistry.getApiKeyAndHeaders`.
- The validated body and turn are branded. Capture owns an append-only request-slot ledger. Assistant starts and ends bind by ordered slot and stable dispatch facts because the pinned host copies the streaming message before finalization. Persisted-entry validation happens through `usage_recorded.entryId`.

## Capability policy

Only these exact rows are enabled.

| Provider | Model | API | Cap |
| --- | --- | --- | --- |
| `step` | `step-5` | `openai-completions` | `max_completion_tokens` |

The pinned Step Code package is `0.84.4` at commit `ed1d6c0a8b6323ec6b0053acafe8b02e1b7e7239`. Its default model is `step-5-preview`, which is deliberately absent. An enabled default-model session therefore skips until a separate review adds that row and an independent fixture.

## Byte and prefix claims

The sentinel adds one non-enumerable, configurable `toJSON` function and returns the original payload. Tests compare `JSON.stringify` before installation, after installation, and the raw loopback request body. No wire marker is added.

The pinned OpenAI adapter creates enumerable `prompt_cache_key` and `prompt_cache_retention` properties whose value is normally `undefined`. The sentinel omits those object fields exactly as `JSON.stringify` does. Undefined array entries and non-enumerable invalid values still fail closed.

Prediction prefix fidelity means deep equality of every preserved field and original message. It is not a claim of universal numeric lexeme identity, provider cache reuse, or exact SDK-added transport-header identity.

A later ordinary payload replacement drops capture and skips. Early serialization followed by replacement remains the accepted public-API limitation. Detecting that sequence with certainty requires a Step Code core hook or request identity.

## Transport and privacy

One 15-second deadline covers auth wait, POST, queue wait, and body read. Transport uses the public `createStepModelQueueFactory()`, refuses redirects, performs no application retry, and caps response bodies at 256 KiB.

The debug log at `getAgentDir()/reply-predictor.log` contains only fixed outcome codes and numeric facts. It uses mode `0600`, a 1 MiB per-file cap, and three rotations. Prompts, payloads, headers, credentials, session identifiers, queue identifiers, and prediction text are never logged.

## Validation

From `packages/reply-predictor/`:

```sh
node --test
bun build src/index.ts --external @step-harness/coding-agent --outdir .test-tmp/build
```

The suite uses synthetic fixtures, scripted fetches, loopback servers, and the installed `step` CLI with isolated HOME and agent directories. It makes no live provider calls.

The integration suite drives the real Step TUI through `agent_start`, `turn_start`, provider serialization, `usage_recorded`, the host `step.turn` end entry, and `agent_settled`. It requires one main request and one queue-aware prediction POST, then compares the raw main bytes and every preserved prediction field.
