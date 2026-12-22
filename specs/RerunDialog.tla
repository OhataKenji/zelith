----------------------------- MODULE RerunDialog -----------------------------
\* Explicit state model for the Run dialog, Re-run options and notice handoff,
\* and invocations started from targets or packages across InvocationView.svelte, AppView.svelte,
\* RunDialog.svelte, and runner.rs.
\*
\* Scope boundary: AppView surface arbitration (palette / workspace / shortcuts)
\* is modeled in ViewSurface.tla. This spec focuses on selected invocation kind,
\* saved detail loading, BEP options state (missing, known-empty, masked, or recorded
\* explicit options), option prefill (Zelith defaults when opening the Run dialog directly,
\* recorded options on Re-run), user edits (including removing BES options),
\* and execution with no hidden BES/color option injection.
\* WorkspaceChange models both workspace loss (A -> null) and switch (A -> B),
\* matching AppView's workspacePath $effect.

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
OptionsStates == {"none", "empty", "recorded", "masked"}
DialogStates == {"closed", "open"}
FlagValues == {"none", "empty", "zelith", "recorded", "filtered"}
OpenFlagValues == {"empty", "zelith", "recorded", "filtered"}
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
  /\ dialogFlags' = CASE optionsState = "recorded" -> "recorded"
                       [] optionsState = "masked" -> "filtered"
                       [] OTHER -> "empty"
  /\ dialogNotice' = (optionsState \in {"none", "masked"})
  /\ executed' = "none"
  /\ UNCHANGED <<invKind, detailLoading, optionsState>>

\* Opening RunDialog from shortcut, palette, or Target/Package Run with options…
\* prefills Zelith's explicit BES/color options and never carries a warning.
OpenRunDirect ==
  /\ dialog = "closed"
  /\ dialog' = "open"
  /\ dialogFlags' = "zelith"
  /\ dialogNotice' = FALSE
  /\ executed' = "none"
  /\ UNCHANGED <<invKind, detailLoading, optionsState>>

\* Direct one-click Target/Package Build/Test/Run passes explicit Zelith options.
DirectTargetRun ==
  /\ dialog = "closed"
  /\ executed' = "zelith"
  /\ UNCHANGED <<invKind, detailLoading, optionsState, dialog, dialogFlags, dialogNotice>>

\* In the Run dialog, the user can edit or clear options and arguments (including BES options).
EditFlags(f) ==
  /\ dialog = "open"
  /\ f \in OpenFlagValues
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

\* Submitting the Run dialog executes exactly the options and arguments shown in the dialog.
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
  \/ DirectTargetRun
  \/ \E f \in OpenFlagValues : EditFlags(f)
  \/ CancelDialog
  \/ SubmitDialog
  \/ WorkspaceChange

Spec == Init /\ [][Next]_vars

\* State invariants
ClosedDialogClean ==
  dialog = "closed" => (dialogFlags = "none" /\ ~dialogNotice)

OpenDialogHasFlags ==
  dialog = "open" => dialogFlags \in OpenFlagValues

OptionsOnlyWhenSavedSettled ==
  optionsState # "none" => (invKind = "saved" /\ ~detailLoading)

\* Cross-action transition invariants (checked across every step in Next)
ExecuteMatchesSource ==
  [][executed' # "none" =>
      \/ (dialog = "open" /\ dialog' = "closed" /\ executed' = dialogFlags)
      \/ (dialog = "closed" /\ dialog' = "closed" /\ executed' = "zelith")]_vars

OpenNoticeOnlyWhenMissingOrMasked ==
  [][(dialog = "closed" /\ dialog' = "open" /\ dialogNotice') =>
      (\/ optionsState = "none" /\ dialogFlags' = "empty"
       \/ optionsState = "masked" /\ dialogFlags' = "filtered")
      /\ (invKind \in {"diagnostic", "saved"} /\ ~detailLoading)]_vars

OpenPrefilledRecordedFlagsOnlyWhenRecorded ==
  [][(dialog = "closed" /\ dialog' = "open" /\ dialogFlags' = "recorded") =>
      (optionsState = "recorded" /\ ~dialogNotice' /\ invKind = "saved" /\ ~detailLoading)]_vars

OpenDirectPrefillsZelithFlagsWithoutNotice ==
  [][(dialog = "closed" /\ dialog' = "open" /\ dialogFlags' = "zelith") => ~dialogNotice']_vars

CloseClearsTransientState ==
  [][(dialog = "open" /\ dialog' = "closed") =>
      (dialogFlags' = "none" /\ ~dialogNotice')]_vars

NoticeNeverAppearsAfterOpen ==
  [][(dialog = "open" /\ dialog' = "open") => (dialogNotice' = dialogNotice)]_vars
=============================================================================
