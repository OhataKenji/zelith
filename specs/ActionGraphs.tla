----------------------------- MODULE ActionGraphs -----------------------------
EXTENDS Naturals
\* actions.rs: three fresh requests can overlap across target and editor.
\* A failed query or row conversion leaves its reservation empty. Readers
\* that already cloned an Arc can finish after reset (see ActionPaging).
Slots == {"target", "editor"}
Ids == 1..3
Empty == [s \in Slots |-> 0]
VARIABLES owner, next, pending, delivered, current, graph, resetting
vars == <<owner, next, pending, delivered, current, graph, resetting>>
Init == /\ owner \in [Ids -> Slots] /\ next = 1
        /\ pending = {} /\ delivered = {}
        /\ current = Empty /\ graph = Empty /\ resetting = FALSE

Begin == LET s == owner[next] IN
    /\ next \in Ids /\ next' = next + 1
    /\ pending' = pending \cup {next}
    /\ current' = [current EXCEPT ![s] = next]
    /\ graph' = [graph EXCEPT ![s] = 0]
    /\ UNCHANGED <<owner, delivered, resetting>>

Finish(i, ok) == LET s == owner[i] IN
    /\ i \in pending /\ pending' = pending \ {i}
    /\ IF ok /\ current[s] = i
       THEN /\ graph' = [graph EXCEPT ![s] = i]
            /\ delivered' = delivered \cup {i}
       ELSE UNCHANGED <<graph, delivered>>
    /\ UNCHANGED <<owner, next, current, resetting>>

Clear(s) == /\ current' = [current EXCEPT ![s] = 0]
            /\ graph' = [graph EXCEPT ![s] = 0]
            /\ UNCHANGED <<owner, next, pending, delivered>>
Release(i) ==
    /\ i \in delivered /\ UNCHANGED resetting
    /\ IF current[owner[i]] = i THEN Clear(owner[i]) ELSE UNCHANGED vars

\* Page load clears one mutex at a time, target first.
Reset == /\ Clear(IF resetting THEN "editor" ELSE "target")
         /\ resetting' = ~resetting
Next == Begin \/ Reset \/ \E i \in Ids : Release(i) \/ \E ok \in BOOLEAN : Finish(i, ok)
Spec == Init /\ [][Next]_vars

Owned == \A s \in Slots :
    /\ (current[s] # 0 => owner[current[s]] = s)
    /\ (graph[s] # 0 => graph[s] = current[s] /\ graph[s] \in delivered)
Independent == [][\A s \in Slots :
    <<current[s], graph[s]>> # <<current'[s], graph'[s]>> =>
        \A t \in Slots \ {s} : UNCHANGED <<current[t], graph[t]>>]_vars
StaleRelease == [][\A i \in delivered :
    Release(i) /\ current[owner[i]] # i => UNCHANGED <<current, graph>>]_vars
InstallCurrent == [][\A i \in pending :
    Finish(i, TRUE) => (i \in delivered') = (current[owner[i]] = i)]_vars
=============================================================================
