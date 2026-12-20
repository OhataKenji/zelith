---- MODULE ComparisonScope ----
EXTENDS Naturals
\* Three older rows, newest first. Only row 1 is in Recent.
\* Eligible means successful, settled, same known command and pattern.
Rows == 1..3
None == 0
VARIABLES local, eligible, visible, saved, result
vars == <<local, eligible, visible, saved, result>>

\* RepositoryScope determines History visibility per workspace. The
\* rows run in either the left workspace or one other workspace.
Workspaces == {"left", "other"}
Init == /\ local \in SUBSET Rows /\ eligible \in SUBSET Rows
        /\ visible \in SUBSET Workspaces
        /\ saved = None /\ result = None

Regroup == /\ visible' \in SUBSET Workspaces
           /\ UNCHANGED <<local, eligible, saved, result>>

Read(id) ==
    /\ result' = IF "left" \in visible /\ (id \in local \/ "other" \in visible)
                 THEN id ELSE None
    /\ saved' = IF result' = None THEN saved ELSE result'
    /\ UNCHANGED <<local, eligible, visible>>

Auto ==
    /\ saved = None
    /\ LET candidates == local \cap eligible
       IN result' = IF "left" \notin visible \/ candidates = {} THEN None
                    ELSE CHOOSE i \in candidates : \A j \in candidates : i <= j
    /\ saved' = result'
    /\ UNCHANGED <<local, eligible, visible>>

Open == IF saved = None THEN Auto ELSE Read(saved)
Next == Regroup \/ Open \/ (\E i \in Rows : Read(i))
Spec == Init /\ [][Next]_vars

PreviousSuccess ==
    [][Auto =>
        IF "left" \notin visible THEN result' = None
        ELSE /\ result' \in (local \cap eligible) \cup {None}
             /\ \A i \in local \cap eligible : 0 < result' /\ result' <= i]_vars

PairScope ==
    [][\A i \in Rows : Read(i) =>
        IF "left" \notin visible \/ (i \notin local /\ "other" \notin visible)
        THEN result' = None /\ saved' = saved
        ELSE result' = i /\ saved' = i]_vars

RestoreWithoutFallback ==
    [][Open /\ saved # None => saved' = saved /\ result' \in {None, saved}]_vars
====
