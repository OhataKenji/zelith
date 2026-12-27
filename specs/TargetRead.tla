----------------------------- MODULE TargetRead ----------------------------
EXTENDS Sequences
\* The same tool can be built directly or as a dependency of app.
Instances == {"target", "exec"}
Top == [root |-> "tool", checksum |-> "target"]
Contexts == {Top} \cup {[root |-> "app", checksum |-> c] : c \in Instances}
Commands == [configured |-> "cquery", actions |-> "aquery"]
VARIABLES phase, page, current, tab, context, calls, selected
vars == <<phase, page, current, tab, context, calls, selected>>
Init == /\ phase = "new" /\ page = TRUE /\ current = TRUE
        /\ tab \in DOMAIN Commands /\ context \in Contexts
        /\ calls = <<>> /\ selected = {}

Start ==
    /\ phase = "new" /\ page /\ current
    /\ phase' = "running"
    /\ calls' = Append(calls, [command |-> Commands[tab], root |-> context.root,
                               config |-> IF tab = "configured" THEN context.checksum ELSE "all"])
    /\ UNCHANGED <<page, current, tab, context, selected>>

\* Bazel applies config() to cquery. The application filters aquery rows.
Reply(dump) ==
    /\ phase = "running" /\ page /\ current
    /\ tab = "configured" => dump \subseteq {calls[1].config}
    /\ selected' = IF tab = "actions" /\ context # Top THEN dump \cap {context.checksum} ELSE dump
    /\ phase' = IF tab = "configured" /\ selected' = {} THEN "failed" ELSE "ready"
    /\ UNCHANGED <<calls, page, current, tab, context>>
Discard == /\ phase = "running" /\ ~(page /\ current) /\ phase' = "done"
           /\ UNCHANGED <<calls, page, current, tab, context, selected>>
Navigate == /\ page' = ~page /\ UNCHANGED <<phase, current, tab, context, calls, selected>>
Replace == /\ current /\ current' = FALSE /\ UNCHANGED <<phase, page, tab, context, calls, selected>>
Next == Start \/ (\E d \in SUBSET Instances : Reply(d)) \/ Discard \/ Navigate \/ Replace
Spec == Init /\ [][Next]_vars

OneQuery == IF phase = "new" THEN calls = <<>>
            ELSE /\ Len(calls) = 1 /\ calls[1].root = context.root
                 /\ calls[1].command = (IF tab = "configured" THEN "cquery" ELSE "aquery")
                 /\ tab = "configured" => calls[1].config = context.checksum
ExactInstance ==
    /\ context # Top => selected \subseteq {context.checksum}
    /\ tab = "configured" /\ phase = "ready" => selected = {context.checksum}
NoOrphanWork == [][~(current /\ page) =>
    /\ UNCHANGED <<calls, selected>>
    /\ phase' \in {"ready", "failed"} => phase' = phase]_vars
=============================================================================
