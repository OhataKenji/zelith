---------------------------- MODULE ShutdownJoin ----------------------------
\* runner.rs: spawn, apply_stop, observe_process, InvocationGuard::drop,
\* exit_stop; state.rs: ProcessGroup::revoke; modules.rs: ModulesOperation.
\* Two reusable slots and one modules guard. "Joined" means their map/set
\* entries are gone, not that an OS thread was joined or a child died.
\* One exit clock crosses kill_at then finish_at for ALL owners. Collapse
\* instants into before/at exit, worker poll and wait errors into revoke,
\* and condvar wakeups into rechecks. A worker KILL may fail at the syscall;
\* only exit can retry it. No signal delivery, PID reuse, panic, scheduler
\* fairness or real-time guarantee. Worker KILL timing is abstract.
CONSTANT Slots
VARIABLES exit, slot, moduleBusy, signals
vars == <<exit, slot, moduleBusy, signals>>
Held == {s \in Slots : slot[s] # "empty"}
Running == {s \in Slots : slot[s] = "running"}
Killable == {s \in Slots : slot[s] \in {"running", "interrupt"}}
Retryable == {s \in Slots : slot[s] = "killFailed"}
Signalable == Killable \cup Retryable \cup {s \in Slots : slot[s] = "kill"}
Joined == Held = {} /\ ~moduleBusy
NoSignal == [int |-> {}, kill |-> {}, requested |-> {}]
Init == /\ exit = "open" /\ moduleBusy = FALSE /\ signals = NoSignal
        /\ slot = [s \in Slots |-> "empty"]

Spawn(s) == /\ exit = "open" /\ s \notin Held
            /\ slot' = [slot EXCEPT ![s] = "running"] /\ signals' = NoSignal
            /\ UNCHANGED <<exit, moduleBusy>>
Acquire == /\ exit = "open" /\ ~moduleBusy /\ moduleBusy' = TRUE /\ signals' = NoSignal
           /\ UNCHANGED <<exit, slot>>
DropModule == /\ moduleBusy /\ moduleBusy' = FALSE /\ signals' = NoSignal
              /\ UNCHANGED <<exit, slot>>
Stop(requester, s) == /\ requester = s /\ s \in Running
           /\ slot' = [slot EXCEPT ![s] = "interrupt"]
           /\ signals' = [NoSignal EXCEPT !.int = {s}, !.requested = {requester}]
           /\ UNCHANGED <<exit, moduleBusy>>
RequestKill(requested, targets, retryable) ==
    /\ slot' = [s \in Slots |-> CASE s \in retryable -> "killFailed"
                                  [] s \in targets -> "kill"
                                  [] OTHER -> slot[s]]
    /\ signals' = [NoSignal EXCEPT !.kill = targets, !.requested = requested]
WorkerKill(s) == /\ s \in Killable
                 /\ \E failed \in {{}, {s}} : RequestKill({s}, {s}, failed)
                 /\ UNCHANGED <<exit, moduleBusy>>
Observe(s) == /\ \/ /\ s \in Signalable \/ slot[s] = "unconfirmed"
                    /\ slot' = [slot EXCEPT ![s] = "reaped"]
                 \/ /\ s \in Signalable
                    /\ slot' = [slot EXCEPT ![s] = "unconfirmed"]
              /\ signals' = NoSignal /\ UNCHANGED <<exit, moduleBusy>>
Release(s) == /\ slot[s] \in {"reaped", "unconfirmed"}
              /\ slot' = [slot EXCEPT ![s] = "empty"]
              /\ signals' = NoSignal
              /\ UNCHANGED <<exit, moduleBusy>>

BeginExit == /\ exit = "open" /\ exit' = "grace"
             /\ signals' = [NoSignal EXCEPT !.int = Running, !.requested = Signalable]
             /\ slot' = [s \in Slots |-> IF s \in Running THEN "interrupt" ELSE slot[s]]
             /\ UNCHANGED moduleBusy
KillAt == /\ exit = "grace" /\ ~Joined /\ exit' = "confirm"
          /\ RequestKill(Signalable, Killable \cup Retryable, {}) /\ UNCHANGED moduleBusy
FinishAt == /\ exit = "confirm" /\ ~Joined /\ exit' = "timedOut"
            /\ slot' = [s \in Slots |-> IF s \in Signalable THEN "unconfirmed" ELSE slot[s]]
            /\ signals' = NoSignal /\ UNCHANGED moduleBusy
ReturnJoined == /\ exit \in {"grace", "confirm"} /\ Joined /\ exit' = "drained"
                /\ signals' = NoSignal /\ UNCHANGED <<slot, moduleBusy>>
Next == Acquire \/ DropModule \/ BeginExit \/ KillAt \/ FinishAt \/ ReturnJoined
        \/ (\E s \in Slots : Spawn(s) \/ WorkerKill(s) \/ Observe(s) \/ Release(s))
        \/ (\E requester, s \in Slots : Stop(requester, s))
        \/ (exit \in {"drained", "timedOut"} /\ Joined /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

SignalOnlyOwned == [][signals'.int \cup signals'.kill \subseteq Signalable]_vars
SignalWithinRequest == [][signals'.int \cup signals'.kill \subseteq signals'.requested]_vars
ReleaseAfterRevoke == [][Signalable \subseteq Held']_vars
AdmissionClosed == [][exit # "open" => Held' \subseteq Held /\ (moduleBusy' => moduleBusy)]_vars
KillOnce == [][/\ signals'.kill = {s \in Signalable : slot'[s] # slot[s] /\
                                                          slot'[s] \in {"kill", "killFailed"}}
              /\ signals'.kill \subseteq (Killable \cup
                  IF exit = "grace" /\ exit' = "confirm" THEN Retryable ELSE {})
              /\ (Signalable \ Killable) \cap Killable' = {}]_vars
TimeoutIsNotJoin == [][exit # "timedOut" /\ exit' = "timedOut" =>
    exit = "confirm" /\ ~Joined /\ Held' = Held /\ moduleBusy' = moduleBusy /\
    {s \in Slots : slot'[s] = "reaped"} = {s \in Slots : slot[s] = "reaped"}]_vars
ExitResult == /\ (exit = "drained" => Joined)
              /\ (exit = "timedOut" => Signalable = {})
=============================================================================
