------------------------- MODULE TargetLockRecovery -------------------------
\* Launch models FIFO through the start reply; TargetSnapshot models the
\* current view. Here each path has a persistent Target demand after that
\* reply. A live Run can drop the lock without leaving the ownership list.
CONSTANT Paths
VARIABLES launch, demand, reply
vars == <<launch, demand, reply>>
Init == /\ launch \in [Paths -> {"holding", "external", "finished"}]
        /\ demand = [p \in Paths |-> "pending"]
        /\ reply = [p \in Paths |-> "none"]

Release(p) ==
    /\ launch[p] \in {"holding", "external"}
    /\ \E after \in {"finished", "handedOff"} :
           /\ (after = "handedOff" => launch[p] = "holding")
           /\ launch' = [launch EXCEPT ![p] = after]
    /\ UNCHANGED <<demand, reply>>

Admit(p) ==
    /\ demand[p] = "pending"
    /\ demand' = [demand EXCEPT ![p] = "reading"]
    /\ reply' = [reply EXCEPT ![p] = CASE launch[p] = "holding" -> "ownedLock"
                                     [] launch[p] = "external" -> "externalLock"
                                     [] OTHER -> "ready"]
    /\ UNCHANGED launch

Settle(p) ==
    /\ demand[p] = "reading"
    /\ demand' = [demand EXCEPT ![p] = CASE reply[p] = "ownedLock" -> "pending"
                                        [] reply[p] = "externalLock" -> "failed"
                                        [] OTHER -> "shown"]
    /\ reply' = [reply EXCEPT ![p] = "none"]
    /\ UNCHANGED launch

Quiet == /\ \A p \in Paths : demand[p] \in {"shown", "failed"}
         /\ UNCHANGED vars
Next == Quiet \/ (\E p \in Paths : Release(p) \/ Admit(p) \/ Settle(p))
Spec == Init /\ [][Next]_vars
        /\ \A p \in Paths : WF_vars(Admit(p)) /\ WF_vars(Settle(p))

KeepDemand == [][\A p \in Paths :
    reply[p] = "ownedLock" /\ reply'[p] = "none" => demand'[p] = "pending"]_vars
ExternalFailureVisible == [][\A p \in Paths :
    reply[p] = "externalLock" /\ reply'[p] = "none" => demand'[p] = "failed"]_vars
\* Require delivery, not native completion; a handed-off Run is still owned.
Recovers == \A p \in Paths :
    (launch[p] \in {"finished", "handedOff"} /\ demand[p] # "failed"
     /\ reply[p] # "externalLock") ~> (demand[p] = "shown")
=============================================================================
