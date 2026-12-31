# Reply predictor GhostEditor lifecycle

## Scope

This slice adds the composer half of the reply predictor. The controller owns offer identity and validity. The editor only renders and accepts a current offer. Production installs the editor before capture becomes eligible, so a session without a working renderer cannot spend money on an invisible prediction.

GhostEditor is implemented. Live Step 5 cache verification passed on 2026-12-31.

## Data shape

The controller keeps the full anchor private and exposes only an immutable view:

```ts
interface OfferView {
  readonly offerId: OfferId;
  readonly text: string;
  readonly generation: ControllerGeneration;
  readonly draftEpoch: DraftEpoch;
}
```

`OfferId`, `ControllerGeneration`, and `DraftEpoch` are branded. The private offer also retains the bound turn, settings revision, and session context. The editor never receives request bodies, session fingerprints, model objects, headers, or credentials.

The controller increments `generation` on lifecycle invalidation and `draftEpoch` on every composer mutation. Claiming or dismissing an offer retires it synchronously. A stale offer cannot be rendered or accepted.

## Module ownership

| Module | Owns |
| --- | --- |
| `controller.ts` | Offer state, epochs, one-call latch, dispatch and commit gates, lifecycle split |
| `settings.ts` | Strict global setting, watcher, synchronous fallback read |
| `editor/contracts.ts` | Offer and editor bridge interfaces |
| `editor/installation.ts` | Stable factory identity, install, active-owner query, conditional restore |
| `editor/ghost-editor.ts` | Native `CustomEditor` subclass |
| `editor/ghost-adapter.ts` | Complete delegation to a prior custom editor or fail-closed probe |
| `editor/ghost-behavior.ts` | Render, acceptance, dismissal, and mutation rules |
| `editor/ghost-render.ts` | Pure cursor-row composition and full-width fit |
| `editor/key-policy.ts` | Host precedence and raw unmodified-key classification |
| `index.ts` | Step event wiring and production composition |

## Lifecycle split

`turn_start` retires the current offer and aborts any in-flight prediction, but it preserves the active capture ledger. Step emits `turn_start` before every provider request in a tool loop, so clearing capture there would destroy the final request needed after settlement.

Full invalidation still clears capture. It runs on submitted input, task stop, model or thinking changes, session switch/fork/tree, compaction, disablement, and shutdown.

Attempt cleanup is attempt-owned. A late cleanup cannot clear a newer run's ledger or a ledger preserved by `turn_start`.

## Factory ownership

The bridge creates one factory identity per runtime. It never wraps itself. Installation captures the previous factory, installs the new factory, and verifies that the host still reports the bridge identity.

Restoration is conditional. If another extension installs a later factory, the predictor becomes permanently inert for that runtime and never overwrites that factory, including after disable and re-enable. A host reset to `undefined` is tolerated.

The pinned host assigns `onSubmit` and `onChange` after the factory returns. The native editor intercepts mutations through `setText`, `insertTextAtCursor`, and delegated input. The prior-editor adapter composes inner and outer callbacks so host assignment still reaches the inner editor.

## Prior custom editors

A prior editor is wrapped only when it exposes the complete required surface:

- Text, render, input, invalidation, insertion, cursor, autocomplete, and focus.
- An `actionHandlers` map for host app actions.
- Safe callback and optional history, expanded text, autocomplete, padding, and appearance delegation.
- Finite, non-negative safe-integer cursor coordinates and a renderable cursor row.

An incomplete editor fails closed. The bridge restores the previous factory and the controller remains without an offer host.

## Rendering and input

Ghost text renders only when all gates pass:

- The bridge is still the active owner.
- The setting is enabled and the offer is current.
- The composer is exactly empty and focused.
- The cursor is line 0, column 0.
- Autocomplete is hidden.
- The rendered row contains one recognizable cursor marker and fake cursor cell.
- The full ghost fits the available width.

The renderer preserves `CURSOR_MARKER` and the fake cursor, inserts dim text after the cursor, and never truncates. Ghost text never enters `getText()` or `getExpandedText()`.

Editor render and input failures are contained. The wrapper retires the offer, reports `not_clean`, and does not leak host exception text into the TUI.

Input precedence mirrors `CustomEditor`:

1. Extension shortcuts.
2. Bracketed paste and clipboard image routing.
3. App actions other than interrupt, including exit, dequeue, history, and model controls.
4. Built-in autocomplete.
5. Escape for a visible ghost.
6. Unmodified Tab or unmodified Right Arrow for a visible ghost.
7. Normal editor handling.

Enter never accepts. Modified arrows and tabs never accept. Acceptance rechecks the current terminal width, claims the offer, and inserts once through the undoable editor path. It never submits.

Every typing, paste, undo, history, external-editor, clearing, and programmatic mutation retires the offer. Type-then-delete cannot revive it because the draft epoch changed.

## Settings behavior

The setting remains global and default-off. Missing, invalid, or disabled settings produce no editor replacement, capture, or request.

When the watcher is unavailable or errors, the controller reads the setting synchronously before render and acceptance. The watcher is installed before the initial asynchronous read, and refresh sequencing prevents an older read from overriding a newer disable. Disablement retires the offer, aborts the attempt, clears capture, and conditionally restores the previous editor. Mid-session enablement installs once or remains fail-closed. A session epoch prevents a late `startSession()` from undoing shutdown, and shutdown still stops settings when editor restoration fails.

## Privacy

Unaccepted prediction text stays in controller and editor memory only. It is not written to the session, transcript, debug log, or telemetry. The debug log still contains only fixed outcome codes and numeric facts.

## Verification

Deterministic tests cover:

- Offer identity, claim, dismiss, and draft-epoch races.
- `turn_start` capture preservation and old-attempt cleanup.
- Active-owner loss and failed installation.
- Stable factory identity and conditional restoration.
- Permanent inertness after foreign factory takeover.
- Complete prior-editor delegation and capability rejection.
- Prior-editor fault containment and watcher-error fallback.
- Ghost width, marker preservation, key precedence, and raw unmodified keys.
- Callback composition, focus, undoable insertion, and no-submit acceptance.
- Shutdown during session start.

The real Step TUI test drives the production installer without a test sink. It proves:

- One main request and one queue-aware prediction POST.
- Ghost paint in the empty composer.
- Tab and Right Arrow acceptance without submission.
- One undo restoring the empty draft.
- Escape and type-then-delete retirement.
- Narrow-width suppression and disabled acceptance.
- Autocomplete precedence.
- History navigation cannot revive a retired ghost.
- A preinstalled pinned-host `CustomEditor` submits exactly once.
- Zero extra prediction requests from composer interaction.

The authenticated live smoke used an isolated TUI session with a stable long system prefix. The final main request reported `cacheRead: 4096`. The predictor sent one replay request whose messages-prefix hash matched the main request hash, and the replay response reported `cached_tokens: 5120` of `prompt_tokens: 6647`. The model abstained from suggesting text, but the cache path and prefix preservation were verified.

Commands:

```sh
cd packages/reply-predictor
npm test
bun build src/index.ts --external @step-harness/coding-agent --external @step-harness/pi-tui --outdir .test-tmp/build
```

## Canon

The implementation follows pinned Step Code `0.84.4` at commit `ed1d6c0a8b6323ec6b0053acafe8b02e1b7e7239`:

- `packages/tui/src/editor-component.ts`
- `packages/tui/src/components/editor.ts`
- `packages/tui/src/tui.ts`
- `packages/coding-agent/src/components/custom-editor.ts`
- `packages/coding-agent/src/core/extensions/types.ts`
- `packages/coding-agent/src/core/keybindings.ts`
- `apps/cli/src/ui/interactive-mode.ts`
- `packages/coding-agent/docs/extensions.md`
- `packages/coding-agent/docs/tui.md`

Canon verdict: follow the public `CustomEditor` and `EditorComponent` contracts. No Step Code core change is proposed.

## Tradeoffs

- The native `CustomEditor` fallback changes the default Step composer frame. This is the accepted V1 tradeoff.
- Arbitrary custom editors cannot be proven behaviorally equivalent. The strict probe preserves the public contract and fails closed when required behavior is missing.
- Right Arrow may conflict with IME candidate navigation on some terminals. Tab remains the fallback.
- Provider cache hits remain probabilistic. This slice proves local prefix and lifecycle safety, not a guaranteed cache hit.
