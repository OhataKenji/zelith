# Feedback

Without a shared rule, a failure can show duplicate **Retry** buttons or hide
inside a collapsed sidebar.

**Show each change once, in the smallest always-visible area, with its next
action and minimal interruption.**

- **1. Interrupt only before unexpected, irreversible data loss**
  - Before loss: explain what will be lost and allow cancel.
  - Otherwise: show feedback in context without interrupting.
- **2. Place once in the smallest always-visible area**
  - Whole app: one message (BES receiver startup failure).
  - One control or setup step: on or beside it (invalid query,
    **Copy** → **Copied**, temporary BES port — Zelith runs bind the active
    port automatically, so only CLI setup changes).
  - One page or section (main pane; never only in a collapsible sidebar):
    - Usable content exists: keep it and show the message with it (build
      failure with its invocation, target refresh warning above the retained
      list).
    - No usable content: replace the empty state with the error and **Retry**
      (History load failure).
- **3. Lead with impact and match the outcome**
  - In progress: name the operation and keep usable results visible.
  - Succeeded: confirm routine actions in place; reserve separate confirmations
    for significant outcomes; show an empty result for zero query matches.
  - Partial: state what is usable and what failed (failed packages).
  - Failed: name the operation and offer recovery; suggest a check if the cause
    is unclear and keep raw diagnostics on demand.
    - Prior results usable: note they are shown and offer **Retry**.
    - No prior results: show input context (target patterns) with **Retry** and
      scope editing.
- **4. Deliver once across all channels**
  - Visual: pair color and icons with text.
  - Assistive: one live region by urgency (`role="status"` for routine updates
    and warnings, `role="alert"` for urgent errors).
  - Keyboard: keep recovery actions reachable with the sidebar hidden.
