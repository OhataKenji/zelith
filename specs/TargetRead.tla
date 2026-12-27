----------------------------- MODULE TargetRead ----------------------------
EXTENDS Sequences
\* One tab read after static detail is available. Replacing the reader
\* retires the job. Leaving the page hides it only while away.
Commands == [configured |-> "cquery", actions |-> "aquery"]
VARIABLES phase, page, current, tab, calls
vars == <<phase, page, current, tab, calls>>
Init == /\ phase = "new" /\ page = TRUE /\ current = TRUE
        /\ tab \in DOMAIN Commands /\ calls = <<>>

Start ==
    /\ phase = "new" /\ page /\ current
    /\ phase' = "running"
    /\ calls' = Append(calls, Commands[tab])
    /\ UNCHANGED <<page, current, tab>>

Reply ==
    /\ phase = "running" /\ page /\ current
    /\ phase' \in {"ready", "failed"}
    /\ UNCHANGED <<calls, page, current, tab>>
Discard == /\ phase = "running" /\ ~(page /\ current) /\ phase' = "done"
           /\ UNCHANGED <<calls, page, current, tab>>
Navigate == /\ page' = ~page /\ UNCHANGED <<phase, current, tab, calls>>
Replace == /\ current /\ current' = FALSE /\ UNCHANGED <<phase, page, tab, calls>>
Next == Start \/ Reply \/ Discard \/ Navigate \/ Replace
Spec == Init /\ [][Next]_vars

OneQuery == IF phase = "new" THEN calls = <<>>
            ELSE calls = <<IF tab = "configured" THEN "cquery" ELSE "aquery">>
NoOrphanWork == [][~(current /\ page) =>
    /\ UNCHANGED calls
    /\ phase' \in {"ready", "failed"} => phase' = phase]_vars
=============================================================================
