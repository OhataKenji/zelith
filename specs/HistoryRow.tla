----------------------------- MODULE HistoryRow -----------------------------
\* One invocation ID can denote different invocations in different workspaces.
\* invocationOwner identifies the workspace of a ZelithOwnedInvocation.
\* Scope-filtered database replies and pushed core state arrive independently.
\* History models replacement of the reader on scope changes.
Owners == {"local", "foreign"}
VARIABLES saved, invocationOwner, diagnostic, sibling, scope
vars == <<saved, invocationOwner, diagnostic, sibling, scope>>
Init == /\ scope \in Owners \cup {"repository", "all"}
        /\ saved = "none" /\ invocationOwner = "none" /\ diagnostic = FALSE /\ sibling \in BOOLEAN
Push == /\ invocationOwner' \in Owners \cup {"none"} /\ sibling' \in BOOLEAN
        /\ UNCHANGED <<saved, diagnostic, scope>>
\* SQLite and the latest core snapshot can disagree about repository membership.
History == /\ saved' \in (IF scope \in Owners THEN {scope} ELSE Owners) \cup {"none"}
           /\ diagnostic' \in BOOLEAN
           /\ UNCHANGED <<invocationOwner, sibling, scope>>
Spec == Init /\ [][Push \/ History]_vars

LocalDiagnostic == diagnostic /\ scope # "foreign"
LiveOwners == CASE scope = "all" -> Owners
                [] scope = "repository" -> IF sibling THEN Owners ELSE {"local"}
                [] OTHER -> {scope}
Pin == invocationOwner \in LiveOwners /\
       (invocationOwner = "local" \/ (saved # "local" /\ ~LocalDiagnostic))
PinnedOwner == IF Pin THEN invocationOwner ELSE "none"
UseSaved == saved # "none" /\ (~Pin \/ saved = PinnedOwner)
Candidate == IF UseSaved THEN saved ELSE PinnedOwner
UseDiagnostic == LocalDiagnostic /\ Candidate # "local"
RowOwner == IF UseDiagnostic THEN "local" ELSE Candidate
ControlOwner == IF UseDiagnostic THEN "none" ELSE
                IF Pin THEN invocationOwner ELSE
                IF UseSaved /\ saved = invocationOwner THEN invocationOwner ELSE "none"
\* Show live status and controls exactly when the row belongs to the live run.
ControlMatchesRow == ControlOwner = IF RowOwner = invocationOwner THEN RowOwner ELSE "none"
LocalPrecedence == scope # "foreign" /\ (diagnostic \/ invocationOwner = "local" \/ saved = "local")
                   => RowOwner = "local"
IndividualScope == scope \in Owners => RowOwner \in {scope, "none"}
ForeignLive == invocationOwner = "foreign" /\ saved = "none" =>
               (RowOwner = "foreign") =
                 (scope = "foreign" \/ (~diagnostic /\ (scope = "all" \/ (scope = "repository" /\ sibling))))
DiagnosticNoControls == UseDiagnostic => ControlOwner = "none"
=============================================================================
