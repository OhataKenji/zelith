-------------------------- MODULE TargetDiscovery --------------------------
\* First automatic scan for one workspace and scope. Workspace opens with
\* info in flight. An open Targets page or search surface keeps demand live.
\* Search includes focus in the Query builder. Explicit reloads and stale
\* replies are covered separately by TargetSnapshot.
VARIABLES info, ready, demand, scan
vars == <<info, ready, demand, scan>>

Init == /\ info = TRUE /\ ready \in BOOLEAN
        /\ demand = FALSE /\ scan = "empty"

\* Observe navigation, info settlement (success or failure), or BES readiness.
Ensure ==
    scan' = IF demand' /\ ready' /\ ~info' /\ scan = "empty"
            THEN "loading" ELSE scan

Navigate == /\ demand' = ~demand /\ UNCHANGED <<info, ready>>
            /\ Ensure
SettleInfo == /\ info /\ info' = FALSE /\ UNCHANGED <<ready, demand>>
              /\ Ensure
Connect == /\ ~ready /\ ready' = TRUE /\ UNCHANGED <<info, demand>>
           /\ Ensure
Reply == /\ scan = "loading" /\ scan' \in {"loaded", "failed"}
         /\ UNCHANGED <<info, ready, demand>>

Next == Navigate \/ SettleInfo \/ Connect \/ Reply
Spec == Init /\ [][Next]_vars

WaitForInfoAndBES == scan # "empty" => ~info /\ ready
ServeVisibleDemand == demand /\ ready /\ ~info => scan # "empty"
NoPrefetch == [][scan = "empty" /\ scan' = "loading" => demand']_vars
NoAutomaticRetry == [][(scan = "loaded" \/ scan = "failed") => scan' = scan]_vars
=============================================================================
