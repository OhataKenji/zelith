----------------------------- MODULE HistoryRow -----------------------------
\* One invocation ID can denote different builds in different workspaces.
\* Scope-filtered database replies and pushed core state arrive independently.
Owners == {"local", "foreign"}
VARIABLES saved, execution, diagnostic, sibling
vars == <<saved, execution, diagnostic, sibling>>
Init == /\ saved = "none" /\ execution = "none" /\ diagnostic = FALSE /\ sibling \in BOOLEAN
Push == /\ execution' \in Owners \cup {"none"} /\ sibling' \in BOOLEAN
        /\ UNCHANGED <<saved, diagnostic>>
History == /\ saved' \in Owners \cup {"none"} /\ diagnostic' \in BOOLEAN
           /\ UNCHANGED <<execution, sibling>>
Spec == Init /\ [][Push \/ History]_vars

Pinned == IF execution = "local" \/ (execution = "foreign" /\ sibling) THEN {execution} ELSE {}
Recorded == {saved} \cap Owners
Diagnostic == IF diagnostic THEN {"local"} \ (Pinned \cup Recorded) ELSE {}
Rows == Pinned \cup Recorded \cup Diagnostic
Control(owner) == IF owner \in Rows /\ owner = execution THEN execution ELSE "none"

ControlMatchesRow == \A owner \in Rows : Control(owner) \in {owner, "none"}
SavedAndLiveCoexist == Recorded \cup Pinned \subseteq Rows
LocalDiagnosticVisible == diagnostic => "local" \in Rows
DiagnosticNoControls == \A owner \in Diagnostic : Control(owner) = "none"
=============================================================================
