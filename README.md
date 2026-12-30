# Step Code Reply Predictor

**Status:** Hackathon application placeholder — implementation starts after acceptance.

Step Code Reply Predictor is a planned Step Code plugin for **StepUp Hackathon 2026** (Build for Step Code track). It predicts what the user is likely to say next by reading their recent corrections and remarks and asking **Step 5** through a separate, forked, cache-reusing **Call**.

## Idea

Users steer Step Code through corrections and remarks — "don't touch that file", "use the existing helper", "actually, keep the migration". The opening prompt rarely contains those preferences; the useful signal sits in the latest feedback.

The plugin:

1. Reads the user's most recent messages, up to 100, focusing on corrections, clarifications, and remarks rather than the first messages in the chat.
2. Extracts the constraints the user keeps repeating.
3. Runs a separate **Call** module on a **fork** of the active session, so the prediction request can reuse the session's prompt cache and never appends the probe to the main conversation.
4. Asks **Step 5** to predict the user's next reply, with a short rationale and the signals it used.

## User-visible result (by Jan 6, 2027)

Before the user types the next message, the plugin surfaces the predicted next message and its rationale inside Step Code (and exposes it to the agent), so the agent can prepare the right change or ask one clarifying question.

## Step 5 role

Step 5 powers the prediction itself: it reasons over up to 100 user corrections/remarks and returns the likely next user reply. The baseline without Step 5 is a single-message heuristic (last user message only), which is compared in the demo.

## Track

Build for Step Code — developer tools must be Step Code plugins. This project is planned as a Step Code plugin/package.

The repository is intentionally README-only while the application is under review; source code will be added if accepted.
