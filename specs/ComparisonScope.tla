---- MODULE ComparisonScope ----
EXTENDS Naturals
\* Three older rows, newest first. Only row 1 is in Recent.
\* Eligible means successful, settled, same known command and arguments.
Rows == 1..3
None == 0
VARIABLES owner, root, eligible, visible, saved, result
vars == <<owner, root, eligible, visible, saved, result>>

\* Visibility is relative to the left invocation's repository.
\* The left workspace need not appear in its recent window.
Workspaces == {"left", "other"}
Init == /\ owner \in [Rows -> Workspaces]
        /\ root \in [Workspaces -> {".", "tools", "unknown"}]
        /\ eligible \in SUBSET Rows
        /\ visible \in SUBSET Workspaces
        /\ saved = None /\ result = None

Regroup == /\ visible' \in SUBSET Workspaces
           /\ UNCHANGED <<owner, root, eligible, saved, result>>

VisiblePair(id) == "left" \in visible /\ owner[id] \in visible

Read(id) ==
    /\ result' = IF VisiblePair(id) THEN id ELSE None
    /\ saved' = IF result' = None THEN saved ELSE result'
    /\ UNCHANGED <<owner, root, eligible, visible>>

Suggestions == {i \in {1} : VisiblePair(i)}
SuggestionScope == IF "left" \in visible /\ owner[1] \in visible
                   THEN Suggestions = {1} ELSE Suggestions = {}

Candidates == {i \in eligible : VisiblePair(i) /\ root[owner[i]] = root["left"]}
Auto ==
    /\ saved = None
    /\ result' = IF Candidates = {} THEN None
                 ELSE CHOOSE i \in Candidates : \A j \in Candidates : i <= j
    /\ saved' = result'
    /\ UNCHANGED <<owner, root, eligible, visible>>

Open == IF saved = None THEN Auto ELSE Read(saved)
Next == Regroup \/ Open \/ (\E i \in Rows : Read(i))
Spec == Init /\ [][Next]_vars

PreviousSuccess ==
    [][Auto =>
        /\ result' \in eligible \cup {None}
        /\ \A i \in eligible :
            IF owner[i] \in visible /\ "left" \in visible /\ root[owner[i]] = root["left"]
            THEN 0 < result' /\ result' <= i
            ELSE result' # i]_vars

PairScope ==
    [][\A i \in Rows : Read(i) =>
        IF "left" \notin visible \/ owner[i] \notin visible
        THEN result' = None /\ saved' = saved
        ELSE result' = i /\ saved' = i]_vars

RestoreWithoutFallback ==
    [][Open /\ saved # None => saved' = saved /\ result' \in {None, saved}]_vars
====
