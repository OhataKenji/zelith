---- MODULE ComparisonScope ----
EXTENDS Naturals
\* One visible left invocation. Three older rows, newest first, with
\* only row 1 in Recent. Eligible abstracts successful, settled rows
\* with the same known command and pattern.
Rows == 1..3
None == 0
VARIABLES local, eligible, repo, root, saved, result
vars == <<local, eligible, repo, root, saved, result>>

\* The non-local rows share a second workspace. Both fields describe
\* its current relationship to the left execution workspace.
Relation == {"same", "different", "unknown"}
Init == /\ local \in SUBSET Rows /\ eligible \in SUBSET Rows
        /\ repo \in Relation /\ root \in Relation
        /\ saved = None /\ result = None

Regroup == /\ repo' \in Relation /\ root' \in Relation
           /\ UNCHANGED <<local, eligible, saved, result>>

Read(id) ==
    /\ result' = IF id \in local \/ (repo = "same" /\ root = "same")
                 THEN id ELSE None
    /\ saved' = IF result' = None THEN saved ELSE result'
    /\ UNCHANGED <<local, eligible, repo, root>>

Auto ==
    /\ saved = None
    /\ LET candidates == local \cap eligible
       IN result' = IF candidates = {} THEN None
                    ELSE CHOOSE i \in candidates : \A j \in candidates : i <= j
    /\ saved' = result'
    /\ UNCHANGED <<local, eligible, repo, root>>

\* Reopening a saved pair goes through the same read as a pasted ID.
Open == IF saved = None THEN Auto ELSE Read(saved)
Next == Regroup \/ Open \/ (\E i \in Rows : Read(i))
Spec == Init /\ [][Next]_vars

PreviousSuccess ==
    [][Auto =>
        /\ result' \in (local \cap eligible) \cup {None}
        /\ \A i \in local \cap eligible : 0 < result' /\ result' <= i]_vars

PairScope ==
    [][\A i \in Rows : Read(i) =>
        IF i \notin local /\ (repo # "same" \/ root # "same")
        THEN result' = None /\ saved' = saved
        ELSE result' = i /\ saved' = i]_vars

RestoreWithoutFallback ==
    [][Open /\ saved # None =>
        saved' = saved /\ result' \in {None, saved} /\
        (result' # None => saved \in local \/ (repo = "same" /\ root = "same"))]_vars
====
