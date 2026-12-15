------------------------ MODULE BuildDiscovery ------------------------
\* One path A. Other workspaces can run independently while A is away.
\* A known build owns the lock until the last local execution leaves.
\* Isolate lock contention: an uncontended query eventually succeeds.
VARIABLES active, running, tree, cached
vars == <<active, running, tree, cached>>
Init == active = TRUE /\ running = FALSE /\ tree = "ready" /\ cached = FALSE
Start == /\ active /\ ~running /\ tree = "ready"
         /\ running' = TRUE /\ UNCHANGED <<active, tree, cached>>
Leave == /\ active /\ active' = FALSE /\ tree' = "empty"
         /\ cached' = (running /\ tree \in {"ready", "retained"})
         /\ UNCHANGED running
Discover == IF running THEN "waiting" ELSE "loading"
Return == /\ ~active /\ active' = TRUE
          /\ tree' = IF cached THEN "retained" ELSE Discover
          /\ UNCHANGED <<running, cached>>
Rescope == /\ cached' = FALSE /\ tree' = IF active THEN Discover ELSE "empty"
           /\ UNCHANGED <<active, running>>
Reply == /\ tree = "loading" /\ tree' = IF running THEN "locked" ELSE "ready"
         /\ UNCHANGED <<active, running, cached>>
Finish == /\ running /\ running' = FALSE /\ cached' = FALSE
          /\ tree' = IF tree \in {"waiting", "retained"} THEN "loading" ELSE tree
          /\ UNCHANGED active
Next == Start \/ Leave \/ Return \/ Rescope \/ Reply \/ Finish
Spec == Init /\ [][Next]_vars /\ WF_vars(Reply)
NoConflict == running => tree # "loading"
KeepTree == active /\ cached => tree = "retained"
RetainOnLeave == [][(active /\ ~active' /\ running /\ tree \in {"ready", "retained"})
                    => cached']_vars
Recovered == (active /\ ~running) ~> (~active \/ tree = "ready")
=======================================================================
