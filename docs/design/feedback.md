# Feedback

**Show each status, warning, or error once, in the smallest always-visible
area, with minimal interruption and any recovery action beside it.**

- **1. Interrupt only before unexpected, irreversible data loss**
  - Before loss: explain what will be lost and allow cancel.
  - Otherwise: show in context.
- **2. Place each message in the smallest always-visible area**
  - Whole app or multiple pages: one message (BES receiver startup failure).
  - One control or setup step: on or beside it (invalid query, routine button
    confirmation, temporary BES port — only CLI setup changes; Zelith runs
    bind it automatically).
  - One page or section (main pane; never only in a collapsible sidebar):
    - Usable content exists: keep it and show the message with it (build
      failure, target refresh warning).
    - No usable content: replace the empty state (History load failure).
- **3. Lead with impact and match the outcome**
  - In progress: name the operation and keep usable content visible.
  - Succeeded: confirm routine actions in place (**Copy** → **Copied**); show
    a separate message only for significant outcomes; show an empty result for
    zero query matches.
  - Partial: state what is usable and what failed (failed packages).
  - Failed: name the operation and recovery; suggest a check if unclear and
    keep diagnostics on demand.
    - Prior results usable: state they are shown and offer **Retry**.
    - No prior results: show input context (target patterns), **Retry**, and
      scope editing.
- **4. Deliver once across visual, assistive, and keyboard channels**
  - Visual: pair color and icons with text.
  - Assistive: one live region (`role="status"` for routine updates and
    warnings, `role="alert"` for urgent errors).
  - Keyboard: keep recovery actions reachable when the sidebar is hidden.
