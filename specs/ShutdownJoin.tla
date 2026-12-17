---------------------------- MODULE ShutdownJoin ----------------------------
\* runner.rs: spawn, interrupt, observe_process, InvocationGuard::drop,
\* exit_stop; state.rs: ProcessGroup::revoke; bazel_output.rs: run_bazel_bounded_in.
\* Two reusable slots and one bounded-command guard (`info`, `mod`). "Joined"
\* means their map/counter entries are zero, not that an OS thread was joined or
\* a child died.
\* One exit clock crosses kill_at then finish_at for ALL owners. Collapse
\* instants into before/at exit, worker poll and wait errors into revoke,
\* and condvar wakeups into rechecks. No signal delivery, PID reuse, panic,
\* scheduler fairness or real-time guarantee. Worker KILL timing is abstract.
CONSTANT Slots
VARIABLES exit, slot, stamp, boundedBusy, signals
vars == <<exit, slot, stamp, boundedBusy, signals>>
Held == {s \in Slots : slot[s] # "empty"}
Signalable == {s \in Slots : slot[s] = "owned"}
Joined == Held = {} /\ ~boundedBusy
Init == /\ exit = "open" /\ boundedBusy = FALSE /\ signals = {}
        /\ slot = [s \in Slots |-> "empty"] /\ stamp = [s \in Slots |-> "none"]

Spawn(s) == /\ exit = "open" /\ s \notin Held
            /\ slot' = [slot EXCEPT ![s] = "owned"] /\ signals' = {}
            /\ UNCHANGED <<exit, stamp, boundedBusy>>
Acquire == /\ exit = "open" /\ ~boundedBusy /\ boundedBusy' = TRUE /\ signals' = {}
           /\ UNCHANGED <<exit, slot, stamp>>
DropBounded == /\ boundedBusy /\ boundedBusy' = FALSE /\ signals' = {}
               /\ UNCHANGED <<exit, slot, stamp>>
Stop(s) == /\ s \in Signalable /\ stamp[s] = "none"
           /\ stamp' = [stamp EXCEPT ![s] = "beforeExit"] /\ signals' = {s}
           /\ UNCHANGED <<exit, slot, boundedBusy>>
WorkerKill(s) == /\ s \in Signalable /\ stamp[s] # "none" /\ signals' = {s}
                 /\ UNCHANGED <<exit, slot, stamp, boundedBusy>>
Observe(s) == /\ slot[s] \in {"owned", "unconfirmed"}
              /\ \E result \in {"reaped", "unconfirmed"} :
                    slot' = [slot EXCEPT ![s] = result]
              /\ signals' = {} /\ UNCHANGED <<exit, stamp, boundedBusy>>
Release(s) == /\ slot[s] \in {"reaped", "unconfirmed"}
              /\ slot' = [slot EXCEPT ![s] = "empty"]
              /\ stamp' = [stamp EXCEPT ![s] = "none"] /\ signals' = {}
              /\ UNCHANGED <<exit, boundedBusy>>

BeginExit == /\ exit = "open" /\ exit' = "grace"
             /\ signals' = {s \in Signalable : stamp[s] = "none"}
             /\ stamp' = [s \in Slots |-> IF s \in signals' THEN "atExit" ELSE stamp[s]]
             /\ UNCHANGED <<slot, boundedBusy>>
KillAt == /\ exit = "grace" /\ ~Joined /\ exit' = "confirm"
          /\ signals' = Signalable /\ UNCHANGED <<slot, stamp, boundedBusy>>
FinishAt == /\ exit = "confirm" /\ ~Joined /\ exit' = "timedOut"
            /\ slot' = [s \in Slots |-> IF s \in Signalable THEN "unconfirmed" ELSE slot[s]]
            /\ signals' = {} /\ UNCHANGED <<stamp, boundedBusy>>
ReturnJoined == /\ exit \in {"grace", "confirm"} /\ Joined /\ exit' = "drained"
                /\ signals' = {} /\ UNCHANGED <<slot, stamp, boundedBusy>>
Next == Acquire \/ DropBounded \/ BeginExit \/ KillAt \/ FinishAt \/ ReturnJoined
        \/ (\E s \in Slots : Spawn(s) \/ Stop(s) \/ WorkerKill(s) \/ Observe(s) \/ Release(s))
        \/ (exit \in {"drained", "timedOut"} /\ Joined /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

SignalOnlyOwned == [][signals' \subseteq Signalable]_vars
AdmissionClosed == [][exit # "open" => Held' \subseteq Held /\ (boundedBusy' => boundedBusy)]_vars
StopTimePreserved == [][\A s \in Held \cap Held' :
    (stamp[s] # "none" \/ slot'[s] = "reaped") => stamp'[s] = stamp[s]]_vars
TimeoutIsNotJoin == [][exit # "timedOut" /\ exit' = "timedOut" =>
    exit = "confirm" /\ ~Joined /\ Held' = Held /\ boundedBusy' = boundedBusy /\
    {s \in Slots : slot'[s] = "reaped"} = {s \in Slots : slot[s] = "reaped"}]_vars
ExitResult == /\ (exit = "drained" => Joined)
              /\ (exit = "timedOut" => Signalable = {})
=============================================================================
