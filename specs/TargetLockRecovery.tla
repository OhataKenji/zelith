------------------------- MODULE TargetLockRecovery -------------------------
\* Launch models FIFO through the start reply; TargetSnapshot models the
\* current view. Here each path has a persistent Target demand after that
\* reply. A live Run can drop the lock without leaving the ownership list.
CONSTANT Paths
VARIABLES launch, external, demand
vars == <<launch, external, demand>>
Init == /\ launch \in [Paths -> {"build", "run", "finished"}]
        /\ external \in [Paths -> BOOLEAN]
        /\ demand = [p \in Paths |-> "pending"]

Release(p) ==
    /\ launch[p] # "finished"
    /\ \E after \in IF launch[p] = "run" THEN {"finished", "handedOff"} ELSE {"finished"} :
           /\ launch' = [launch EXCEPT ![p] = after]
    /\ UNCHANGED <<demand, external>>

ReleaseExternal(p) ==
    /\ external[p]
    /\ external' = [external EXCEPT ![p] = FALSE]
    /\ UNCHANGED <<demand, launch>>

Admit(p) ==
    /\ demand[p] = "pending"
    /\ launch[p] # "build"
    /\ demand' = [demand EXCEPT ![p] = IF launch[p] \in {"run", "handedOff"}
                                        THEN "blocking" ELSE "nonblocking"]
    /\ UNCHANGED <<launch, external>>

Settle(p) ==
    /\ demand[p] = "nonblocking" \/
         (demand[p] = "blocking" /\ launch[p] # "run" /\ ~external[p])
    /\ demand' = [demand EXCEPT ![p] = IF external[p] THEN "failed" ELSE "shown"]
    /\ UNCHANGED <<launch, external>>

Quiet == /\ \A p \in Paths : demand[p] \in {"shown", "failed"}
         /\ UNCHANGED vars
Next == Quiet \/ (\E p \in Paths : Release(p) \/ ReleaseExternal(p) \/ Admit(p) \/ Settle(p))
Spec == Init /\ [][Next]_vars
        /\ \A p \in Paths : WF_vars(Admit(p)) /\ WF_vars(Settle(p))

NoReadDuringBuild == \A p \in Paths : launch[p] = "build" => demand[p] = "pending"
NoRetry == [][\A p \in Paths : demand[p] # "pending" => demand'[p] # "pending"]_vars
\* Require settlement once free, not that Bazel releases a lock.
Recovers == \A p \in Paths :
    (launch[p] \in {"finished", "handedOff"} /\ demand[p] # "failed"
     /\ ~external[p]) ~> (demand[p] = "shown")
=============================================================================
