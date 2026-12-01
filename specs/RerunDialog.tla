----------------------------- MODULE RerunDialog -----------------------------
\* Explicit state model for invocation Re-run -> RunDialog across
\* InvocationView.svelte, AppView.svelte, and RunDialog.svelte.
\*
\* Models selected invocation kind, saved detail loading, BEP options state
\* (missing, known-empty, Zelith-injected-only, or user explicit flags),
\* RunDialog visibility, prefilled/edited flags, warning notice, and execution.
\* Verifies that Re-run always opens RunDialog (never executes directly),
\* waits for saved details to settle, distinguishes missing options from
\* known-empty / Zelith-only flags, and never leaks warnings across opens.

VARIABLES
  invKind,
  detailLoading,
  optionsState,
  dialog,
  dialogFlags,
  dialogNotice,
  executed

vars == <<invKind, detailLoading, optionsState, dialog, dialogFlags, dialogNotice, executed>>

InvKinds == {"none", "live", "diagnostic", "saved"}
OptionsStates == {"none", "empty", "flags_only_zelith", "flags_user"}
DialogStates == {"closed", "open"}
FlagValues == {"none", "empty", "user"}
RerunSources == {"header", "failed_test"}

TypeOK ==
  /\ invKind \in InvKinds
  /\ detailLoading \in BOOLEAN
  /\ optionsState \in OptionsStates
  /\ dialog \in DialogStates
  /\ dialogFlags \in FlagValues
  /\ dialogNotice \in BOOLEAN
  /\ executed \in FlagValues

Init ==
  /\ invKind = "none"
  /\ detailLoading = FALSE
  /\ optionsState = "none"
  /\ dialog = "closed"
  /\ dialogFlags = "none"
  /\ dialogNotice = FALSE
  /\ executed = "none"

SelectInvocation(kind) ==
  /\ dialog = "closed"
  /\ kind \in InvKinds
  /\ invKind' = kind
  /\ detailLoading' = (kind = "saved")
  /\ optionsState' = "none"
  /\ executed' = "none"
  /\ UNCHANGED <<dialog, dialogFlags, dialogNotice>>

FinishDetail(opts) ==
  /\ invKind = "saved"
  /\ detailLoading
  /\ opts \in OptionsStates
  /\ detailLoading' = FALSE
  /\ optionsState' = opts
  /\ executed' = "none"
  /\ UNCHANGED <<invKind, dialog, dialogFlags, dialogNotice>>

\* Header Re-run is enabled for diagnostic or settled saved invocations.
\* Failed-test row Re-run is enabled only for settled saved invocations.
ClickRerun(src) ==
  /\ dialog = "closed"
  /\ src \in RerunSources
  /\ IF src = "header"
     THEN (invKind = "diagnostic") \/ (invKind = "saved" /\ ~detailLoading)
     ELSE (invKind = "saved" /\ ~detailLoading)
  /\ dialog' = "open"
  /\ dialogFlags' = IF optionsState = "flags_user" THEN "user" ELSE "empty"
  /\ dialogNotice' = (optionsState = "none")
  /\ executed' = "none"
  /\ UNCHANGED <<invKind, detailLoading, optionsState>>

\* Opening RunDialog from shortcut or Run with flags... never carries a Re-run warning.
OpenRunDirect ==
  /\ dialog = "closed"
  /\ dialog' = "open"
  /\ dialogFlags' = "empty"
  /\ dialogNotice' = FALSE
  /\ executed' = "none"
  /\ UNCHANGED <<invKind, detailLoading, optionsState>>

EditFlags(f) ==
  /\ dialog = "open"
  /\ f \in {"empty", "user"}
  /\ dialogFlags' = f
  /\ executed' = "none"
  /\ UNCHANGED <<invKind, detailLoading, optionsState, dialog, dialogNotice>>

CancelDialog ==
  /\ dialog = "open"
  /\ dialog' = "closed"
  /\ dialogFlags' = "none"
  /\ dialogNotice' = FALSE
  /\ executed' = "none"
  /\ UNCHANGED <<invKind, detailLoading, optionsState>>

SubmitDialog ==
  /\ dialog = "open"
  /\ dialog' = "closed"
  /\ executed' = dialogFlags
  /\ dialogFlags' = "none"
  /\ dialogNotice' = FALSE
  /\ UNCHANGED <<invKind, detailLoading, optionsState>>

WorkspaceChange ==
  /\ invKind' = "none"
  /\ detailLoading' = FALSE
  /\ optionsState' = "none"
  /\ dialog' = "closed"
  /\ dialogFlags' = "none"
  /\ dialogNotice' = FALSE
  /\ executed' = "none"

Next ==
  \/ \E k \in InvKinds : SelectInvocation(k)
  \/ \E o \in OptionsStates : FinishDetail(o)
  \/ \E s \in RerunSources : ClickRerun(s)
  \/ OpenRunDirect
  \/ \E f \in {"empty", "user"} : EditFlags(f)
  \/ CancelDialog
  \/ SubmitDialog
  \/ WorkspaceChange

Spec == Init /\ [][Next]_vars

\* State invariants
ClosedDialogClean ==
  dialog = "closed" => (dialogFlags = "none" /\ ~dialogNotice)

OpenDialogHasFlags ==
  dialog = "open" => dialogFlags \in {"empty", "user"}

OptionsOnlyWhenSavedSettled ==
  optionsState # "none" => (invKind = "saved" /\ ~detailLoading)

\* Action properties
RerunNeverExecutesDirectly ==
  [][\A s \in RerunSources : ClickRerun(s) => (dialog' = "open" /\ executed' = "none")]_vars

RerunRequiresSettledDetails ==
  [][\A s \in RerunSources : ClickRerun(s) => (invKind # "live" /\ (invKind = "saved" => ~detailLoading))]_vars

ZelithFlagsStrippedAndMissingWarned ==
  [][\A s \in RerunSources : ClickRerun(s) =>
      /\ dialogNotice' = (optionsState = "none")
      /\ dialogFlags' = IF optionsState = "flags_user" THEN "user" ELSE "empty"]_vars

DirectOpenNeverLeaksNotice ==
  [][OpenRunDirect => (dialog' = "open" /\ dialogFlags' = "empty" /\ ~dialogNotice')]_vars

SubmitExecutesDialogFlags ==
  [][SubmitDialog => (dialog' = "closed" /\ ~dialogNotice' /\ executed' = dialogFlags)]_vars

CancelDoesNotExecute ==
  [][CancelDialog => (dialog' = "closed" /\ ~dialogNotice' /\ executed' = "none")]_vars
=============================================================================
