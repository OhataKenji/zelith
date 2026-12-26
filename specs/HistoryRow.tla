----------------------------- MODULE HistoryRow -----------------------------
\* One invocation ID can denote different invocations in different workspaces.
\* invocationOwner identifies the workspace of a ZelithOwnedInvocation.
\* Scope-filtered database replies and pushed core state arrive independently.
Owners == {"local", "foreign"}
VARIABLES saved, invocationOwner, diagnostic, sibling
vars == <<saved, invocationOwner, diagnostic, sibling>>
Init == /\ saved = "none" /\ invocationOwner = "none" /\ diagnostic = FALSE /\ sibling \in BOOLEAN
Push == /\ invocationOwner' \in Owners \cup {"none"} /\ sibling' \in BOOLEAN
        /\ UNCHANGED <<saved, diagnostic>>
History == /\ saved' \in Owners \cup {"none"} /\ diagnostic' \in BOOLEAN
           /\ UNCHANGED <<invocationOwner, sibling>>
Spec == Init /\ [][Push \/ History]_vars

Pin == invocationOwner = "local" \/
       (invocationOwner = "foreign" /\ sibling /\ saved # "local" /\ ~diagnostic)
PinnedOwner == IF Pin THEN invocationOwner ELSE "none"
UseSaved == saved # "none" /\ (~Pin \/ saved = PinnedOwner)
Candidate == IF UseSaved THEN saved ELSE PinnedOwner
UseDiagnostic == diagnostic /\ Candidate # "local"
RowOwner == IF UseDiagnostic THEN "local" ELSE Candidate
ControlOwner == IF UseDiagnostic THEN "none" ELSE
                IF Pin THEN invocationOwner ELSE
                IF UseSaved /\ saved = invocationOwner THEN invocationOwner ELSE "none"
\* The live status icon and controls must refer to the displayed invocation.
ControlMatchesRow == ControlOwner # "none" => ControlOwner = RowOwner /\ RowOwner = invocationOwner
LocalPrecedence == (diagnostic \/ invocationOwner = "local" \/ saved = "local") => RowOwner = "local"
DiagnosticNoControls == UseDiagnostic => ControlOwner = "none"
=============================================================================
