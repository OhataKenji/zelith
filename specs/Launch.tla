------------------------------- MODULE Launch -------------------------------
EXTENDS Naturals
CONSTANT Paths, Slots, Jobs
VARIABLES reads, workspace, live, launch, target, feedback, detached, focus
vars == <<reads, workspace, live, launch, target, feedback, detached, focus>>
Init == /\ reads = [s \in Slots |-> "free"] /\ workspace \in Paths /\ live = TRUE
        /\ launch = [j \in Jobs |-> "idle"] /\ target = [j \in Jobs |-> workspace]
        /\ feedback = "none" /\ detached = {} /\ focus = "none"
Busy(path) == \E s \in Slots : reads[s] = path
Reserved(path) == \E j \in Jobs : target[j] = path /\ launch[j] # "idle"
Sending(path) == \E j \in Jobs : target[j] = path /\ launch[j] = "sent"
Read(s) == /\ live /\ reads[s] = "free" /\ ~Busy(workspace) /\ ~Reserved(workspace)
           /\ reads' = [reads EXCEPT ![s] = workspace]
           /\ UNCHANGED <<workspace, live, launch, target, feedback, detached, focus>>
FinishRead(s) == /\ reads[s] # "free" /\ reads' = [reads EXCEPT ![s] = "free"]
                 /\ UNCHANGED <<workspace, live, launch, target, feedback, detached, focus>>
Submit(j) == /\ live /\ feedback = "none" /\ launch[j] = "idle"
             /\ launch' = [launch EXCEPT ![j] = "waiting"]
             /\ target' = [target EXCEPT ![j] = workspace]
             /\ feedback' = j /\ detached' = detached \ {j}
             /\ UNCHANGED <<reads, workspace, live, focus>>
Outstanding == {j \in Jobs : launch[j] # "idle"}
Navigate == /\ live /\ workspace' \in Paths /\ feedback' = "none" /\ focus' = "none"
            /\ detached' = Outstanding /\ UNCHANGED <<reads, live, launch, target>>
Dispatch(j) == /\ live /\ launch[j] = "waiting" /\ ~Busy(target[j])
               /\ ~Sending(target[j])
               /\ launch' = [launch EXCEPT ![j] = "sent"]
               /\ UNCHANGED <<reads, workspace, live, target, feedback, detached, focus>>
Reply(j,ok,owned) ==
    /\ launch[j] = "sent" /\ (owned => ok)
    /\ launch' = [launch EXCEPT ![j] = IF owned THEN "owned" ELSE "idle"]
    /\ feedback' = IF feedback = j THEN "none" ELSE feedback
    /\ focus' = IF live /\ ok /\ feedback = j THEN j ELSE focus
    /\ UNCHANGED <<reads, workspace, live, target, detached>>
ReleaseLaunch(j) == /\ launch[j] = "owned" /\ launch' = [launch EXCEPT ![j] = "idle"]
                    /\ UNCHANGED <<reads, workspace, live, target, feedback, detached, focus>>
Dispose == /\ live /\ live' = FALSE /\ feedback' = "none" /\ detached' = Outstanding
           /\ launch' = [j \in Jobs |-> IF launch[j] = "waiting" THEN "idle" ELSE launch[j]]
           /\ UNCHANGED <<reads, workspace, target, focus>>
Quiet == /\ ~live /\ Outstanding = {} /\ ~(\E p \in Paths : Busy(p)) /\ UNCHANGED vars
ReadAny == \E s \in Slots : Read(s)
FinishStart(j) == \E ok, owned \in BOOLEAN : Reply(j,ok,owned)
Next == ReadAny \/ (\E s \in Slots : FinishRead(s))
        \/ (\E j \in Jobs : Submit(j) \/ Dispatch(j) \/ FinishStart(j) \/ ReleaseLaunch(j))
        \/ Navigate \/ Dispose \/ Quiet
Spec == Init /\ [][Next]_vars /\ WF_vars(ReadAny)
        /\ \A s \in Slots : WF_vars(FinishRead(s))
        /\ \A j \in Jobs : SF_vars(Dispatch(j)) /\ WF_vars(FinishStart(j))
SafeDispatch == [][\A j \in Jobs : (launch[j] = "waiting" /\ launch'[j] = "sent")
                    => live /\ ~Busy(target[j]) /\ ~Sending(target[j])]_vars
NoOvertake == [][\A s \in Slots : (reads[s] = "free" /\ reads'[s] # "free")
                    => ~Reserved(reads'[s])]_vars
SafeFocus == [][focus' # focus /\ focus' \in Jobs
                => live /\ focus' \notin detached /\ target[focus'] = workspace]_vars
\* Strong fairness abstracts FIFO among submitted starts on the same path.
Unblocked == \A j \in Jobs : (launch[j] = "waiting") ~> (launch[j] # "waiting")
\* ReadAny represents a persistent demand. An owned launch need not finish,
\* but once the current path stays unreserved it cannot stay unread.
ReadsResume == \A p \in Paths : ~<>[](live /\ workspace = p /\ ~Reserved(p) /\ ~Busy(p))
=============================================================================
