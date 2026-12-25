# Feedback

Zelith reports status, warnings, and errors across target discovery, builds,
history, modules, queries, and the Build Event Service (BES) receiver. Without
a shared rule, a single failure can appear twice with duplicate **Retry**
buttons or disappear when the sidebar is hidden.

**Show each change once, in the smallest always-visible area that covers the
impact, with the next action attached and minimal interruption.**

```mermaid
flowchart TD
  Root["Show each change once, in the smallest always-visible area, with the next action and minimal interruption"]
  Root --> I["1. Interrupt only before unexpected, irreversible data loss"]
  Root --> W["2. Place once in the smallest always-visible area"]
  Root --> C["3. Lead with impact and match the outcome"]
  Root --> S["4. Deliver once across visual, assistive, and keyboard channels"]

  I --> I1["Before loss: warn and allow cancel"]
  I --> I2["All other changes: show in context"]

  W --> W1["Whole app: one app-wide message"]
  W --> W2["One control or setup step: on or beside it"]
  W --> W3["One page or section, usable content exists: main pane with content"]
  W --> W4["One page or section, no usable content: main pane replaces empty state"]

  C --> C1["In progress"]
  C --> C2["Succeeded in full"]
  C --> C3["Partially succeeded"]
  C --> C4["Failed"]

  S --> S1["Visual: text with color and icons"]
  S --> S2["Assistive: one live-region announcement"]
  S --> S3["Keyboard: reachable with sidebar hidden"]
```

## 1. Interrupt only before unexpected, irreversible data loss

- **Before unexpected, irreversible data loss:** Warn before the action takes
  effect. Explain what would be lost and let people cancel.
- **Afterward and for all other changes:** Do not interrupt. Show feedback in
  context so people can keep working.

## 2. Place each change once in the smallest always-visible area

Pick the first scope that covers the impact:

- **Whole app:** Show one app-wide message.
  - Example: If the BES receiver cannot start, explain that Zelith cannot
    receive build events.
- **One control or setup instruction:** Show feedback on or beside that control.
  - Examples: If the receiver uses a temporary port, show the port beside the
    CLI setup command (Zelith's own runs bind the active port automatically).
    If a query expression is invalid, explain the correction beside the editor.
    If a routine action finishes, update its button in place.
- **One page or section:** Show one message in the main pane. Do not place the
  only warning or recovery action inside a collapsible sidebar.
  - **Usable content exists:** Keep the content visible and show the message
    with it. Examples: keep a build failure with its invocation; if a target
    refresh fails, show one warning in the main pane above the retained target
    list.
  - **No usable content exists:** Replace the empty state in the main pane with
    the message and recovery action. Example: if History fails to load and no
    entries remain, replace the empty state with the error and **Retry**.

## 3. Lead with the impact and match the message to the outcome

- **In progress:** Name the operation. Keep any usable results visible while it
  runs.
- **Succeeded in full:**
  - Routine action: confirm in place (for example, **Copy** to **Copied**).
  - Significant outcome: show a separate confirmation only when it matters.
  - Query with no matches: show an empty result.
- **Partially succeeded:** State what is available and what may be missing.
  - Example: Keep the target list usable and identify any packages that failed
    to load.
- **Failed:** Name the failed operation and offer a recovery action. If the
  cause is uncertain, suggest a check. Keep raw diagnostics available on demand.
  - **Previous results are still usable:** State that retained results are
    shown and offer **Retry** (for example, "Refresh failed. Showing the last
    successful module graph.").
  - **No previous results are usable:** Show the context needed to retry or
    adjust input (for example, if target discovery fails, show the target
    discovery patterns and offer **Retry** and a way to edit scope).

## 4. Deliver each change once across visual, assistive, and keyboard channels

- **Visual:** Pair color and icons with text.
- **Assistive:** Announce each change once with a live region matched to
  urgency: `role="status"` (polite) for routine updates and warnings, and
  `role="alert"` for urgent errors.
- **Keyboard:** Keep recovery actions reachable by keyboard even when the
  sidebar is hidden.
