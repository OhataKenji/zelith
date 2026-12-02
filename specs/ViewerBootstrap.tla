---------------------------- MODULE ViewerBootstrap ----------------------------
\* First-party embed.html. Both keys use the viewer's origin. Read, parse
\* and write of a single key are synchronous; any can throw.
VARIABLES pc, theme, traceDoctor
vars == <<pc,theme,traceDoctor>>
Init == pc = "settings" /\ theme \in {"unset","custom"} /\ traceDoctor \in {"unset","enabled","disabled"}
Settings == /\ pc = "settings" /\ pc' = "flags"
            /\ theme' = IF theme = "unset" THEN "dark" ELSE theme
            /\ UNCHANGED traceDoctor
Flags == /\ pc = "flags" /\ pc' = "redirect" /\ traceDoctor' = "disabled" /\ UNCHANGED theme
StorageError == /\ pc \in {"settings","flags"} /\ pc' = "redirect" /\ UNCHANGED <<theme,traceDoctor>>
Redirect == /\ pc = "redirect" /\ pc' = "viewer" /\ UNCHANGED <<theme,traceDoctor>>
Step == Settings \/ Flags \/ StorageError \/ Redirect
Next == Step \/ (pc = "viewer" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Step)
CustomSettingsSurvive == [][theme = "custom" => theme' = "custom"]_vars
ReadyEvenOnStorageError == <>(pc = "viewer")
FlagWriteDisablesDoctor == [][Flags => traceDoctor' = "disabled"]_vars
=============================================================================
