---------------------------- MODULE Invocation ----------------------------
\* One receiver and one reusable invocation slot. Revocation is distinct
\* from release: a worker can still own output after the pid is gone.
VARIABLES receiver, shutdown, process, signalled, killAttempts
vars == <<receiver, shutdown, process, signalled, killAttempts>>
Killable == {"running", "interrupt"}
Live == Killable \cup {"kill"}
Listening == {"preferred", "fallback"}
Init == /\ receiver = "starting" /\ shutdown = FALSE /\ process = "absent" /\ signalled = "none"
        /\ killAttempts = "zero"
Bind == /\ receiver = "starting" /\ receiver' \in Listening
        /\ UNCHANGED <<process, shutdown, killAttempts>> /\ signalled' = "none"
Fail == /\ receiver # "unavailable" /\ receiver' = "unavailable"
        /\ UNCHANGED <<process, shutdown, killAttempts>> /\ signalled' = "none"
Start == /\ receiver \in Listening /\ ~shutdown /\ process = "absent"
         /\ process' = "running" /\ UNCHANGED <<receiver, shutdown>> /\ signalled' = "none"
         /\ killAttempts' = "zero"
Stop == /\ process = "running" /\ process' = "interrupt"
        /\ signalled' = "int" /\ UNCHANGED <<receiver, shutdown, killAttempts>>
Exit == /\ ~shutdown /\ shutdown' = TRUE
        /\ process' = IF process = "running" THEN "interrupt" ELSE process
        /\ signalled' = (IF process = "running" THEN "int" ELSE "none")
        /\ UNCHANGED <<receiver, killAttempts>>
\* Model the grace deadlines and capture failure as selectable events.
RequestKill(reason) ==
    /\ CASE reason = "stopGrace" -> process = "interrupt"
         [] reason = "exitGrace" -> shutdown
         [] reason = "captureFailure" -> TRUE
    /\ process \in Killable /\ process' = "kill"
    /\ killAttempts' = IF killAttempts = "zero" THEN "one" ELSE "repeated"
    /\ signalled' = "kill" /\ UNCHANGED <<receiver, shutdown>>
Kill == \E reason \in {"stopGrace", "exitGrace", "captureFailure"} : RequestKill(reason)
Revoke == /\ process \in Live /\ process' = "draining"
          /\ signalled' = "none" /\ UNCHANGED <<receiver, shutdown, killAttempts>>
Release == /\ process # "absent" /\ process' = "absent"
           /\ signalled' = "none" /\ UNCHANGED <<receiver, shutdown, killAttempts>>
\* Missing, repeated or foreign stop: no signal.
Ignore == /\ signalled' = "none" /\ UNCHANGED <<receiver, shutdown, process, killAttempts>>
Next == Bind \/ Fail \/ Start \/ Stop \/ Exit \/ Kill \/ Revoke \/ Release \/ Ignore
Spec == Init /\ [][Next]_vars
StartGate == [][(process = "absent" /\ process' = "running")
                => receiver \in Listening /\ ~shutdown]_vars
NoRevokedSignal == [][process \notin Live => signalled' = "none"]_vars
KillOnce == killAttempts # "repeated"
ShutdownGate == shutdown => process # "running"
=============================================================================
