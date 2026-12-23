----------------------------- MODULE RerunDialog -----------------------------
\* Explicit state model for the Run dialog, Re-run options and notice handoff,
\* and invocations started from targets or packages across InvocationView.svelte, AppView.svelte,
\* RunDialog.svelte, and runner.rs.
\*
\* Scope boundary: AppView surface arbitration (palette / workspace / shortcuts)
\* is modeled in ViewSurface.tla. This spec focuses on selected invocation kind,
\* saved detail loading, BEP options, option prefill (Zelith defaults when opening
\* the Run dialog directly, unmasked options on Re-run), user edits (including removing BES options),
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
\* "mixed" and "pair" contain the same assignment and a reusable option.
\* "pair", "idPair" and "cachePair" report the flag and value separately. A literal
\* marker cannot be distinguished from a redaction in the recording.
OptionsStates == {"none", "empty", "recorded", "literal", "mixed", "pair", "masked", "idPair", "cachePair"}
DialogStates == {"closed", "open"}
FlagValues == {"none", "empty", "recorded", "zelith", "edited"}
OpenFlagValues == FlagValues \ {"none"}
RerunSources == {"header", "failed_test"}
Assignment == "--test_env=NAME=<REDACTED>"
Override == "--default_override=<REDACTED>"
Literal == "--define=TAG=<REDACTED>"
Cache == "--remote_cache=https://<REDACTED>@cache.example"

TypeOK ==
  /\ invKind \in InvKinds
  /\ detailLoading \in BOOLEAN
  /\ optionsState \in OptionsStates
  /\ dialog \in DialogStates
  /\ dialogFlags \in FlagValues
  /\ dialogNotice \in {"none", "missing", Assignment, Override, Literal, Cache}
  /\ executed \in FlagValues

Init ==
  /\ invKind = "none"
  /\ detailLoading = FALSE
  /\ optionsState = "none"
  /\ dialog = "closed"
  /\ dialogFlags = "none"
  /\ dialogNotice = "none"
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
  /\ dialogFlags' = IF optionsState \in {"recorded", "mixed", "pair", "cachePair"}
                    THEN "recorded" ELSE "empty"
  /\ dialogNotice' = CASE optionsState = "none" -> "missing"
                       [] optionsState = "literal" -> Literal
                       [] optionsState \in {"mixed", "pair"} -> Assignment
                       [] optionsState = "cachePair" -> Cache
                       [] optionsState = "masked" -> Override
                       [] OTHER -> "none"
  /\ executed' = "none"
  /\ UNCHANGED <<invKind, detailLoading, optionsState>>

\* Opening RunDialog from shortcut, palette, or Target/Package Run with options…
\* prefills Zelith's explicit BES/color options and never carries a warning.
OpenRunDirect ==
  /\ dialog = "closed"
  /\ dialog' = "open"
  /\ dialogFlags' = "zelith"
  /\ dialogNotice' = "none"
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
  /\ dialogNotice' = "none"
  /\ executed' = "none"
  /\ UNCHANGED <<invKind, detailLoading, optionsState>>

\* Submitting the Run dialog executes exactly the options and arguments shown in the dialog.
SubmitDialog ==
  /\ dialog = "open"
  /\ dialog' = "closed"
  /\ executed' = dialogFlags
  /\ dialogFlags' = "none"
  /\ dialogNotice' = "none"
  /\ UNCHANGED <<invKind, detailLoading, optionsState>>

WorkspaceChange ==
  /\ invKind' = "none"
  /\ detailLoading' = FALSE
  /\ optionsState' = "none"
  /\ dialog' = "closed"
  /\ dialogFlags' = "none"
  /\ dialogNotice' = "none"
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
  dialog = "closed" => (dialogFlags = "none" /\ dialogNotice = "none")

OpenDialogHasFlags ==
  dialog = "open" => dialogFlags \in OpenFlagValues

OptionsOnlyWhenSavedSettled ==
  optionsState # "none" => (invKind = "saved" /\ ~detailLoading)

\* Cross-action transition invariants (checked across every step in Next)
ExecuteMatchesSource ==
  [][executed' # "none" =>
      \/ (dialog = "open" /\ dialog' = "closed" /\ executed' = dialogFlags)
      \/ (dialog = "closed" /\ dialog' = "closed" /\ executed' = "zelith")]_vars

\* Both Re-run sources show named omissions outside of the executable flags.
RerunPrefill ==
  [][(\E src \in RerunSources : ClickRerun(src)) =>
      /\ invKind \in {"diagnostic", "saved"} /\ ~detailLoading
      /\ <<dialogFlags', dialogNotice'>> =
          CASE optionsState = "none" -> <<"empty", "missing">>
            [] optionsState = "empty" -> <<"empty", "none">>
            [] optionsState = "recorded" -> <<"recorded", "none">>
            [] optionsState = "idPair" -> <<"empty", "none">>
            [] optionsState = "literal" -> <<"empty", Literal>>
            [] optionsState = "mixed" -> <<"recorded", Assignment>>
            [] optionsState = "pair" -> <<"recorded", Assignment>>
            [] optionsState = "cachePair" -> <<"recorded", Cache>>
            [] optionsState = "masked" -> <<"empty", Override>>]_vars

OpenDirectPrefillsZelithFlagsWithoutNotice ==
  [][OpenRunDirect => (dialogFlags' = "zelith" /\ dialogNotice' = "none")]_vars

CloseClearsTransientState ==
  [][(dialog = "open" /\ dialog' = "closed") =>
      (dialogFlags' = "none" /\ dialogNotice' = "none")]_vars

NoticeNeverAppearsAfterOpen ==
  [][(dialog = "open" /\ dialog' = "open") => (dialogNotice' = dialogNotice)]_vars
=============================================================================
