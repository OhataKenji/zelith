# Feedback

Without a shared rule, a failure can show duplicate **Retry** buttons or hide
inside a collapsed sidebar.

**Show each change once, in the smallest always-visible area, with its next
action and minimal interruption.**

```mermaid
flowchart TD
  Root["Show each change once, always visible, with its next action"]
  Root --> I["1. Interrupt only before unexpected, irreversible data loss"]
  Root --> W["2. Place once in the smallest always-visible area"]
  Root --> C["3. Lead with impact and match the outcome"]
  Root --> S["4. Deliver once across all channels"]

  I --> I1["Before loss: warn and allow cancel"]
  I --> I2["Otherwise: show in context"]

  W --> W1["Whole app: one app-wide message"]
  W --> W2["One control/setup step: on or beside it"]
  W --> W3["Page/section with content: main pane"]
  W --> W4["Page/section empty: replace empty state"]

  C --> C1["In progress: name op, keep usable results"]
  C --> C2["Succeeded: in place / empty result"]
  C --> C3["Partial: state usable vs failed"]
  C --> C4["Failed: op + recovery (+ prior results if usable)"]

  S --> S1["Visual: text + color/icon"]
  S --> S2["Assistive: one live region"]
  S --> S3["Keyboard: sidebar-independent"]
```

- **1 (Interrupt):** Explain what will be lost before the action runs.
- **2 (Place):** App-wide for BES receiver startup failure. Control-level for
  invalid queries, **Copy** → **Copied**, and temporary BES ports (Zelith runs
  bind the active port automatically, so only CLI setup changes). Never put the
  only warning or **Retry** inside a collapsible sidebar; keep build failures
  with their invocation, target refresh warnings above the retained list, and
  History load failures in place of the empty state.
- **3 (Content):** Reserve separate confirmations for significant outcomes. For
  failures, suggest a check if the cause is unclear and keep raw diagnostics on
  demand; without prior results, show input context (such as target patterns)
  with **Retry** and scope editing.
- **4 (Deliver):** Use `role="status"` for routine updates and warnings, and
  `role="alert"` for urgent errors.
