# Feedback

Match the interruption to the consequence. Keep each problem and its recovery
action together in one place. These conventions apply Apple's
[Feedback guidelines](https://developer.apple.com/design/human-interface-guidelines/feedback)
to Zelith.

| Situation | Where to respond | Example |
| --- | --- | --- |
| A value needs correction | Beside the field | Explain why a query cannot run. |
| A feature is working with a limitation | Near the affected control | Show a temporary BES port with CLI setup. |
| Only part of a result is available | Above the affected result | Keep the target tree usable and say what may be missing. |
| A refresh failed | Beside the retained data | Identify the previous result and offer Retry. |
| Nothing can be shown | In the main pane | Explain the failure and offer a way to change the inputs. |
| An action risks unexpected, irreversible data loss | Before the action | Interrupt only while the user can still prevent the loss. |

## Recovery

- Distinguish a successful empty result from a failed request. Keep usable
  content visible during a retry.
- Lead with the impact. Suggest a check when the cause is uncertain. Keep
  diagnostic output available on demand.
- Keep a build failure with the invocation. Reserve app-wide messages for
  problems that affect work across pages.
- Confirm routine actions in place, such as a checkmark on the copy button.
  Reserve explicit confirmations for significant outcomes.

## Accessibility

Use text alongside color and icons. Announce a change once. Use a polite
status for routine updates and an alert for urgent failures. Keep recovery
actions reachable by keyboard, including when the sidebar is hidden.
