------------------------- MODULE TargetLockRecovery -------------------------
\* Launch models FIFO through the start reply; TargetSnapshot models the
\* current view. Here each path has a persistent Target demand after that
\* reply. A live Run can drop the lock without leaving the ownership list.
CONSTANT Paths
VARIABLES launch, external, demand
vars == <<launch, external, demand>>
Init == /\ launch \in [Paths -> {"build", "run", "handedOff", "finished"}]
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

Locked(p) == launch[p] = "run" \/ external[p]

Read(p) ==
    /\ demand[p] = "pending"
    /\ launch[p] # "build"
    /\ demand' = [demand EXCEPT ![p] = IF Locked(p) THEN "failed" ELSE "shown"]
    /\ UNCHANGED <<launch, external>>

Quiet == /\ \A p \in Paths : demand[p] \in {"shown", "failed"}
         /\ UNCHANGED vars
Next == Quiet \/ (\E p \in Paths : Release(p) \/ ReleaseExternal(p) \/ Read(p))
Spec == Init /\ [][Next]_vars
        /\ \A p \in Paths : WF_vars(Read(p))

NoReadDuringBuild == \A p \in Paths : launch[p] = "build" => demand[p] = "pending"
NoRetry == [][\A p \in Paths : demand[p] # "pending" => demand'[p] # "pending"]_vars
LockFailureVisible == [][\A p \in Paths :
    Locked(p) /\ demand[p] # demand'[p] => demand'[p] = "failed"]_vars
\* An in-flight Run can still fail fast; handoff permits a new read without
\* waiting for process exit. No progress condition requires any lock to release.
Recovers == \A p \in Paths :
    (launch[p] \in {"finished", "handedOff"} /\ ~external[p] /\ demand[p] = "pending")
        ~> (demand[p] = "shown")
=============================================================================
