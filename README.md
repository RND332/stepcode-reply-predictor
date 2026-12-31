# Step Code Reply Predictor

**Status:** v0.1.0 released. Default-off capture-to-Call and GhostEditor lifecycle implemented. Live cache verification passed.

Step Code Reply Predictor is a Step Code extension package for **StepUp Hackathon 2026** (Build for Step Code track). It predicts what the user is likely to say next by replaying the final provider request through a separate, prefix-preserving **Call** module.

## Idea

Users steer Step Code through corrections and remarks such as "don't touch that file", "use the existing helper", and "actually, keep the migration". The opening prompt rarely contains those preferences. The useful signal sits in the latest feedback.

The plugin:

1. Captures the final Chat Completions request during dispatch and uses it only after a clean settled turn.
2. Clones the request and appends one prediction instruction without changing the main transcript or prompt prefix.
3. Uses the same active model, reasoning settings, tools, sampling, and cache-routing fields.
4. Returns one plain-text suggestion or `NO_PREDICTION`.

## User-visible result (by Jan 6, 2027)

Before the user types the next message, the plugin shows one dim suggestion in the empty composer. Tab or Right Arrow fills the draft. Escape dismisses it. Acceptance never sends the message, starts an agent turn, executes a tool, or injects agent context.

## Product spec

Read [the product spec](docs/product/autocomplete-user-mimicry.md) for scope, cache safety, UX, implementation design, accepted risks, and verification.

The feature uses the same active model as the session. The built-in Step provider uses OpenAI-compatible Chat Completions, so Step 5 sessions preserve the parent request prefix. Other API shapes are skipped in V1. Each eligible turn adds one billed prediction request. Cache hits are measured, not guaranteed.

## Implementation

The default-off capture-to-Call and GhostEditor lifecycle live in [`packages/reply-predictor`](packages/reply-predictor). It proves byte-transparent capture, conservative request binding, prefix-preserving body construction, queue-aware transport, and real TUI ghost interaction. The credentialed live-cache smoke passed on 2026-12-31 with a 4,096-token main cache read and a 5,120-token prediction cache read.

Run the deterministic suite with:

```bash
cd packages/reply-predictor
npm test
```

## Development workflow

This repository uses [pstack](docs/pstack.md) through StepCode's shared Agent Skills support. `AGENTS.md` loads `poteto-mode` for non-trivial work, and `.stepcode/pstack-models.md` records the models available for delegation.

Check the integration with:

```bash
python3 scripts/check-pstack.py
```

## Track

Build for Step Code. Developer tools must be Step Code plugins. This project is a Step Code plugin/package.

The package source, tests, product spec, research, and design records are included in this repository.
