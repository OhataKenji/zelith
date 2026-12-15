------------------------ MODULE BuildDiscovery ------------------------
\* Two resident slots (most recent first), three canonical paths. The UI
\* uses four slots. "selected" represents a tree with a selection and tab.
\* TargetSnapshot checks individual refresh tokens within a resident.
Paths == {"A","B","C"}
None == "none"
VARIABLES active, previous, tree, running, retired
vars == <<active, previous, tree, running, retired>>
Residents == {active, previous} \ {None}
Init == /\ active = "A" /\ previous = None
        /\ tree = [p \in Paths |-> IF p = active THEN "loading" ELSE "absent"]
        /\ running = {} /\ retired = {}
Discover(p) == IF p \in running THEN "empty" ELSE "loading"
Switch(p) ==
    /\ p # active /\ active' = p /\ previous' = active
    /\ tree' = [q \in Paths |-> IF q = active \/ (q = p /\ p = previous)
                               THEN tree[q] ELSE IF q = p THEN Discover(p) ELSE "absent"]
    /\ retired' = retired \cup {q \in Residents \ {active,p} : tree[q] = "loading"}
    /\ UNCHANGED running
Rescope(p) ==
    /\ p \in Residents
    /\ tree' = [tree EXCEPT ![p] = IF p = active THEN Discover(p) ELSE "empty"]
    /\ retired' = IF tree[p] = "loading" THEN retired \cup {p} ELSE retired
    /\ UNCHANGED <<active, previous, running>>
Start == /\ tree[active] \in {"ready","selected"}
         /\ running' = running \cup {active}
         /\ UNCHANGED <<active, previous, tree, retired>>
Finish(p) == /\ p \in running /\ running' = running \ {p}
             /\ UNCHANGED <<active, previous, tree, retired>>
Refresh == /\ tree[active] # "loading" /\ active \notin running
        /\ tree' = [tree EXCEPT ![active] = "loading"]
        /\ UNCHANGED <<active, previous, running, retired>>
Reply(p) == /\ tree[p] = "loading"
            /\ tree' = [tree EXCEPT ![p] = "ready"]
            /\ UNCHANGED <<active, previous, running, retired>>
Late(p) == /\ p \in retired /\ retired' = retired \ {p}
           /\ UNCHANGED <<active, previous, tree, running>>
Select == /\ tree[active] = "ready" /\ tree' = [tree EXCEPT ![active] = "selected"]
          /\ UNCHANGED <<active, previous, running, retired>>
Next == Start \/ Select \/ Refresh \/
        (\E p \in Paths : Switch(p) \/ Rescope(p) \/ Finish(p) \/ Reply(p) \/ Late(p))
Spec == Init /\ [][Next]_vars /\ (\A p \in Paths : WF_vars(Reply(p)))
Bounded == active # previous /\ Residents = {p \in Paths : tree[p] # "absent"}
NoConflict == \A p \in running : tree[p] # "loading"
Reuse == [][active' # active => previous' = active /\
            (\A p \in Residents \cap Residents' : tree'[p] = tree[p])]_vars
LateSilent == [][retired \ retired' # {} => UNCHANGED tree]_vars
Isolated == [][(\E p \in Paths \ {active} : Reply(p)) => tree'[active] = tree[active]]_vars
ManualRetry == [](tree[active] = "empty" /\ active \notin running => ENABLED Refresh)
NoAutoRefresh == [][running' \subseteq running /\ running' # running => UNCHANGED tree]_vars
\* A submitted refresh with a stable scope and residency can complete.
Recovered == \A p \in Paths :
    (<>[](active = p) /\ <>[][~Rescope(p)]_vars /\ []<>(tree[p] # "empty"))
    => []<>(tree[p] \in {"ready","selected"})
=======================================================================
