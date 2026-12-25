# Feedback

**Show each change once, where people can act on it, with as little
interruption as the consequences allow.** Keep the message and any recovery
action together.

## Interrupt only to prevent unexpected, irreversible data loss

Warn people before the action takes effect. Explain what they would lose
and let them cancel. For all other changes, let them keep working and
show feedback in context.

## Choose the smallest area that covers the impact

```mermaid
flowchart TD
  Scope("Does it affect work across pages?")
  Scope -->|Yes| App["One app-wide message"]
  Scope -->|No| Control("Is it specific to one field or control?")
  Control -->|Yes| Inline["Beside that field or control"]
  Control -->|No| Content("Is there usable content to show?")
  Content -->|Yes| Local["Beside the content"]
  Content -->|No| Pane["In the main pane"]
```

- **Across pages.** If the Build Event Service (BES) receiver cannot start,
  explain that Zelith cannot receive build events.
- **One control.** If the receiver works on a temporary port, show the port
  beside the CLI setup command. If a query expression is invalid, explain
  the correction beside the editor.
- **Usable content.** Keep a build failure with its invocation. If a target
  refresh fails, show one warning above the retained tree.
- **No usable content.** If History fails to load and no entries remain,
  replace the empty state with the error and **Retry** in the main pane.

Keep recovery actions reachable by keyboard even when the sidebar is hidden.

## Explain what people can do next

Lead with the impact. Use text alongside color and icons. Announce each
change once, using a polite status for routine updates and an alert for
urgent failures.

- **In progress.** Name the operation. Keep usable results visible during
  a retry.
- **Succeeded in full.** Confirm routine actions in place, such as changing
  **Copy** to **Copied**. Reserve separate confirmations for significant
  outcomes. If a query finds no matches, show an empty result.
- **Partially succeeded.** Say what is available and what may be missing.
  For example, keep the target tree usable and identify any packages
  that failed to load.
- **Failed.** Name the failed operation and offer a way to recover. If the
  cause is uncertain, suggest a check. Keep diagnostics available on demand.
  - **If previous results are still usable**, keep them visible and offer
    **Retry**. For example, “Refresh failed. Showing the last successful
    module graph.”
  - **Otherwise**, explain how to try again. For example, if target
    discovery fails, show the target patterns and offer **Retry** and
    **Edit target patterns**.

These conventions apply Apple's
[Feedback guidelines](https://developer.apple.com/design/human-interface-guidelines/feedback)
to Zelith.
