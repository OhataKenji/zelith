# Feedback

Without a shared rule, failures show duplicate **Retry** buttons or hide in a
collapsed sidebar.

**Show each change once, in the smallest always-visible area, with its next
action and minimal interruption.**

- **1. Interrupt only before unexpected, irreversible data loss**
  - Before loss: explain the loss and allow cancel.
  - Otherwise: show in context.
- **2. Scope**
  - Whole app: one message (BES receiver startup failure).
  - One control or setup step: on or beside it (invalid query,
    **Copy** → **Copied**, temporary BES port — only CLI setup changes;
    Zelith runs bind it automatically).
  - One page or section (main pane, not only the sidebar):
    - With usable content: show the message with it (build failure, target
      refresh warning).
    - Without usable content: replace the empty state with the error and
      **Retry** (History load failure).
- **3. Message (lead with impact)**
  - In progress: name the operation; keep usable content.
  - Succeeded: confirm routine actions in place; reserve separate
    confirmations for significant outcomes; show an empty result for zero
    matches.
  - Partial: state what works and what failed (failed packages).
  - Failed: name the operation and recovery; suggest a check if unclear; keep
    diagnostics on demand.
    - Prior results usable: note they are shown and offer **Retry**.
    - No prior results: show input context (target patterns), **Retry**, and
      scope editing.
- **4. Accessibility**
  - Visual: pair color and icons with text.
  - Assistive: one live region (`role="status"` for routine updates and
    warnings, `role="alert"` for urgent errors).
  - Keyboard: reachable without the sidebar.
