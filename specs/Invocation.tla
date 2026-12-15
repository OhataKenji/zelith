---------------------------- MODULE Invocation ----------------------------
\* One receiver and one reusable invocation slot with a functioning worker.
\* A worker can still own output after signal ownership is revoked.
\* Assumes accepted syscalls; exit's failed-syscall retry and per-slot
\* authorization are covered separately by ShutdownJoin.
VARIABLES receiver, shutdown, process, signalled, killAttempts
vars == <<receiver, shutdown, process, signalled, killAttempts>>
Live == {"running", "interrupt", "confirm"}
Listening == {"preferred", "fallback"}
Init == /\ receiver = "starting" /\ shutdown = FALSE /\ process = "absent" /\ signalled = {}
        /\ killAttempts = "zero"
Bind == /\ receiver = "starting" /\ receiver' \in Listening
        /\ UNCHANGED <<process, shutdown>> /\ signalled' = {}
Fail == /\ receiver # "unavailable" /\ receiver' = "unavailable"
        /\ UNCHANGED <<process, shutdown>> /\ signalled' = {}
Start == /\ receiver \in Listening /\ ~shutdown /\ process = "absent"
         /\ process' = "running" /\ UNCHANGED <<receiver, shutdown>> /\ signalled' = {}
         /\ killAttempts' = "zero"
Stop == /\ process = "running" /\ process' = "interrupt"
        /\ signalled' = {"int"}
        /\ UNCHANGED <<receiver, shutdown>>
Exit == /\ ~shutdown /\ shutdown' = TRUE
        /\ process' = IF process = "running" THEN "interrupt" ELSE process
        /\ signalled' = (IF process = "running" THEN {"int"} ELSE {})
        /\ UNCHANGED receiver
\* A distinct foreground job is independent of the owned-group KILL.
ReadFailed == /\ process \in {"running", "interrupt"} /\ killAttempts = "zero"
                 /\ signalled' = {"ownedKill"} /\ UNCHANGED <<receiver, shutdown, process>>
Escalate == /\ process = "interrupt" /\ process' = "confirm"
            /\ signalled' = {"foregroundKill"} \cup
                (IF killAttempts = "zero" THEN {"ownedKill"} ELSE {})
            /\ UNCHANGED <<receiver, shutdown>>
Revoke == /\ process \in Live /\ process' = "draining"
          /\ signalled' = {} /\ UNCHANGED <<receiver, shutdown>>
Release == /\ process = "draining" /\ process' = "absent"
           /\ signalled' = {} /\ UNCHANGED <<receiver, shutdown>>
\* Missing, repeated or foreign stop: no signal.
Ignore == /\ signalled' = {} /\ UNCHANGED <<receiver, shutdown, process>>
CountKill == killAttempts' =
    IF "ownedKill" \in signalled'
    THEN IF killAttempts = "zero" THEN "one" ELSE "repeated"
    ELSE killAttempts
Observe == /\ (Bind \/ Fail \/ Stop \/ Exit \/ ReadFailed \/ Escalate \/ Revoke \/ Release \/ Ignore)
           /\ CountKill
Next == Start \/ Observe
Spec == Init /\ [][Next]_vars
StartGate == [][(process = "absent" /\ process' = "running")
                => receiver \in Listening /\ ~shutdown]_vars
NoRevokedSignal == [][process \notin Live => signalled' = {}]_vars
ReleaseAfterRevoke == [][(process \in Live => ~(process' = "absent"))]_vars
ForegroundOnEscalation ==
    [][("foregroundKill" \in signalled') <=> (process = "interrupt" /\ process' = "confirm")]_vars
ReadFailurePreservesStopPhase ==
    (process \in {"running", "interrupt"} /\ killAttempts = "zero") =>
        ENABLED (Next /\ UNCHANGED process /\ signalled' = {"ownedKill"})
KillOnce == killAttempts # "repeated"
ShutdownGate == shutdown => process # "running"
=============================================================================
