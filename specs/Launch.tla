------------------------------- MODULE Launch -------------------------------
EXTENDS Naturals
CONSTANT Paths, Jobs
VARIABLES workspace, live, launch, target, feedback, detached, focus
vars == <<workspace, live, launch, target, feedback, detached, focus>>
Init == /\ workspace \in Paths /\ live = TRUE
        /\ launch = [j \in Jobs |-> "idle"] /\ target = [j \in Jobs |-> workspace]
        /\ feedback = "none" /\ detached = {} /\ focus = "none"
Submit(j) == /\ live /\ feedback = "none" /\ launch[j] = "idle"
             /\ launch' = [launch EXCEPT ![j] = "sent"]
             /\ target' = [target EXCEPT ![j] = workspace]
             /\ feedback' = j /\ detached' = detached \ {j}
             /\ UNCHANGED <<workspace, live, focus>>
Outstanding == {j \in Jobs : launch[j] # "idle"}
Navigate == /\ live /\ workspace' \in Paths /\ feedback' = "none" /\ focus' = "none"
            /\ detached' = Outstanding /\ UNCHANGED <<live, launch, target>>
Reply(j,ok) == /\ launch[j] = "sent" /\ launch' = [launch EXCEPT ![j] = "idle"]
               /\ feedback' = IF feedback = j THEN "none" ELSE feedback
               /\ focus' = IF live /\ ok /\ feedback = j THEN j ELSE focus
               /\ UNCHANGED <<workspace, live, target, detached>>
Dispose == /\ live /\ live' = FALSE /\ feedback' = "none" /\ detached' = Outstanding
           /\ UNCHANGED <<workspace, launch, target, focus>>
Quiet == /\ ~live /\ Outstanding = {} /\ UNCHANGED vars
Next == (\E j \in Jobs : Submit(j) \/ Reply(j,TRUE) \/ Reply(j,FALSE))
        \/ Navigate \/ Dispose \/ Quiet
Spec == Init /\ [][Next]_vars
SafeFocus == [][focus' # focus /\ focus' \in Jobs
                => live /\ focus' \notin detached /\ target[focus'] = workspace]_vars
\* Focus identifies the launch routed to openInvocation. HistorySelection
\* decides whether the Running filter can show that invocation's detail.
CurrentLaunchRoutes == [][\A j \in Jobs :
    live /\ feedback = j /\ Reply(j,TRUE) => focus' = j]_vars
=============================================================================
