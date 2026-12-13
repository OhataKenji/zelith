---------------------------- MODULE Invocation ----------------------------
\* One receiver and one reusable invocation slot with a functioning worker.
\* A worker can still own output after signal ownership is revoked.
\* Assumes accepted syscalls; exit's failed-syscall retry and per-slot
\* authorization are covered separately by ShutdownJoin.
VARIABLES receiver, shutdown, process, signalled, killAttempts
vars == <<receiver, shutdown, process, signalled, killAttempts>>
Killable == {"running", "interrupt"}
Killed == {"kill", "killBounded"}
Live == Killable \cup Killed
Listening == {"preferred", "fallback"}
Init == /\ receiver = "starting" /\ shutdown = FALSE /\ process = "absent" /\ signalled = "none"
        /\ killAttempts = "zero"
Bind == /\ receiver = "starting" /\ receiver' \in Listening
        /\ UNCHANGED <<process, shutdown>> /\ signalled' = "none"
Fail == /\ receiver # "unavailable" /\ receiver' = "unavailable"
        /\ UNCHANGED <<process, shutdown>> /\ signalled' = "none"
Start == /\ receiver \in Listening /\ ~shutdown /\ process = "absent"
         /\ process' = "running" /\ UNCHANGED <<receiver, shutdown>> /\ signalled' = "none"
         /\ killAttempts' = "zero"
InterruptPhase ==
    CASE process = "running" -> "interrupt"
      [] process = "kill" -> "killBounded"
      [] OTHER -> process
Stop == /\ process \in {"running", "kill"} /\ process' = InterruptPhase
        /\ signalled' = (IF process = "running" THEN "int" ELSE "none")
        /\ UNCHANGED <<receiver, shutdown>>
Exit == /\ ~shutdown /\ shutdown' = TRUE
        /\ process' = InterruptPhase
        /\ signalled' = (IF process = "running" THEN "int" ELSE "none")
        /\ UNCHANGED receiver
\* Model the grace deadlines and capture failure as selectable events.
RequestKill(reason) ==
    /\ CASE reason = "stopGrace" -> process = "interrupt"
         [] reason = "exitGrace" -> shutdown
         [] reason = "captureFailure" -> TRUE
    /\ process \in Killable
    /\ process' = IF process = "running" /\ reason = "captureFailure"
                   THEN "kill" ELSE "killBounded"
    /\ signalled' = "kill" /\ UNCHANGED <<receiver, shutdown>>
Kill == \E reason \in {"stopGrace", "exitGrace", "captureFailure"} : RequestKill(reason)
Revoke == /\ process \in Live /\ process' = "draining"
          /\ signalled' = "none" /\ UNCHANGED <<receiver, shutdown>>
Release == /\ process = "draining" /\ process' = "absent"
           /\ signalled' = "none" /\ UNCHANGED <<receiver, shutdown>>
\* Missing, repeated or foreign stop: no signal.
Ignore == /\ signalled' = "none" /\ UNCHANGED <<receiver, shutdown, process>>
CountKill == killAttempts' =
    IF signalled' = "kill"
    THEN IF killAttempts = "zero" THEN "one" ELSE "repeated"
    ELSE killAttempts
Observe == /\ (Bind \/ Fail \/ Stop \/ Exit \/ Kill \/ Revoke \/ Release \/ Ignore)
           /\ CountKill
Next == Start \/ Observe
Spec == Init /\ [][Next]_vars
StartGate == [][(process = "absent" /\ process' = "running")
                => receiver \in Listening /\ ~shutdown]_vars
NoRevokedSignal == [][process \notin Live => signalled' = "none"]_vars
ReleaseAfterRevoke == [][(process \in Live => ~(process' = "absent"))]_vars
KillOnce == killAttempts # "repeated"
ShutdownGate == shutdown => process # "running"
=============================================================================
