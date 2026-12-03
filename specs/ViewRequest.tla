------------------------------ MODULE ViewRequest ------------------------------
\* WorkspaceSwitcher, PerfettoView and TargetsPanel are projections of one
\* current promise (#await). This models replacement and render eligibility;
\* starting a new promise does not cancel its native IPC. Keys represent
\* distinct requests, including a retry against the same path or label.
CONSTANT Requests
VARIABLES issued, waiting, current, shown, mounted
vars == <<issued,waiting,current,shown,mounted>>
Init == issued = {} /\ waiting = {} /\ current = "none" /\ shown = "idle" /\ mounted = TRUE
Start(r) == mounted /\ r \notin issued /\ current' = r /\ shown' = "loading"
            /\ issued' = issued \cup {r} /\ waiting' = waiting \cup {r} /\ UNCHANGED mounted
Reply(r,result) == r \in waiting /\ waiting' = waiting \ {r}
                   /\ shown' = (IF mounted /\ current = r THEN result ELSE shown)
                   /\ UNCHANGED <<current,mounted,issued>>
Clear == mounted /\ current' = "none" /\ shown' = "idle" /\ UNCHANGED <<issued,waiting,mounted>>
Destroy == mounted /\ mounted' = FALSE /\ current' = "none" /\ shown' = "idle" /\ UNCHANGED <<issued,waiting>>
Next == (\E r \in Requests : Start(r) \/ (\E result \in {"ready","failed"} : Reply(r,result)))
        \/ Clear \/ Destroy \/ (~mounted /\ waiting = {} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
OwnedRender == (shown = "loading") = (current \in waiting) /\ (shown = "idle") = (current = "none")
StaleIgnored == [][\A r \in Requests, result \in {"ready","failed"} :
                   Reply(r,result) /\ r # current => UNCHANGED shown]_vars
Retired == [][~mounted => mounted' = FALSE /\ shown' = "idle"]_vars
=============================================================================
