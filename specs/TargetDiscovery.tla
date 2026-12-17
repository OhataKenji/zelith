-------------------------- MODULE TargetDiscovery --------------------------
\* First automatic scan for one workspace and scope. Workspace opens with
\* info in flight. An open Targets page or search surface keeps demand live.
\* A Query builder focus is a one-shot request. Explicit reloads and stale
\* replies are covered separately by TargetSnapshot.
VARIABLES info, ready, demand, scan
vars == <<info, ready, demand, scan>>

Init == /\ info = TRUE /\ ready \in BOOLEAN
        /\ demand = FALSE /\ scan = "empty"

\* Observe navigation, info settlement (success or failure), or BES readiness.
Ensure(focus) ==
    scan' = IF (demand' \/ focus) /\ ready' /\ ~info' /\ scan = "empty"
            THEN "loading" ELSE scan

Navigate == /\ demand' = ~demand /\ UNCHANGED <<info, ready>>
            /\ Ensure(FALSE)
SettleInfo == /\ info /\ info' = FALSE /\ UNCHANGED <<ready, demand>>
              /\ Ensure(FALSE)
Connect == /\ ~ready /\ ready' = TRUE /\ UNCHANGED <<info, demand>>
           /\ Ensure(FALSE)
Focus == /\ UNCHANGED <<info, ready, demand>> /\ Ensure(TRUE)
Reply == /\ scan = "loading" /\ scan' \in {"loaded", "failed"}
         /\ UNCHANGED <<info, ready, demand>>

Next == Navigate \/ SettleInfo \/ Connect \/ Focus \/ Reply
Spec == Init /\ [][Next]_vars

WaitForInfoAndBES == scan # "empty" => ~info /\ ready
ServeVisibleDemand == demand /\ ready /\ ~info => scan # "empty"
NoPrefetch == [][scan = "empty" /\ scan' = "loading" => demand' \/ Focus]_vars
NoAutomaticRetry == [][(scan = "loaded" \/ scan = "failed") => scan' = scan]_vars
=============================================================================
