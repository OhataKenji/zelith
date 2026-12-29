---------------------------- MODULE ShutdownJoin ----------------------------
\* runner.rs: spawn, interrupt, observe_process, InvocationGuard::drop,
\* exit_stop; state.rs: ProcessGroup::revoke; bazel_output.rs: run_bazel_bounded.
\* Two reusable slots and two bounded-command guards (`info`, `mod`). "Joined"
\* means their map/counter entries are zero, not that an OS thread was joined or
\* a child died.
\* One exit clock crosses kill_at then finish_at for ALL owners. Collapse
\* instants into before/at exit, worker poll and wait errors into revoke,
\* and condvar wakeups into rechecks. No signal delivery, PID reuse, panic,
\* scheduler fairness or real-time guarantee. Worker KILL timing is abstract.
EXTENDS Naturals, FiniteSets
CONSTANT Slots, Guards
VARIABLES exit, slot, stamp, liveGuards, boundedRunning, signals
bounded == <<liveGuards, boundedRunning>>
vars == <<exit, slot, stamp, bounded, signals>>
Held == {s \in Slots : slot[s] # "empty"}
Signalable == {s \in Slots : slot[s] = "owned"}
Joined == Held = {} /\ boundedRunning = 0
Init == /\ exit = "open" /\ liveGuards = {} /\ boundedRunning = 0 /\ signals = {}
        /\ slot = [s \in Slots |-> "empty"] /\ stamp = [s \in Slots |-> "none"]

Spawn(s) == /\ exit = "open" /\ s \notin Held
            /\ slot' = [slot EXCEPT ![s] = "owned"] /\ signals' = {}
            /\ UNCHANGED <<exit, stamp, bounded>>
Acquire(g) == /\ exit = "open" /\ g \notin liveGuards
              /\ liveGuards' = liveGuards \cup {g} /\ boundedRunning' = boundedRunning + 1
              /\ signals' = {} /\ UNCHANGED <<exit, slot, stamp>>
DropBounded(g) == /\ g \in liveGuards
                  /\ liveGuards' = liveGuards \ {g} /\ boundedRunning' = boundedRunning - 1
                  /\ signals' = {} /\ UNCHANGED <<exit, slot, stamp>>
Stop(s) == /\ s \in Signalable /\ stamp[s] = "none"
           /\ stamp' = [stamp EXCEPT ![s] = "beforeExit"] /\ signals' = {s}
           /\ UNCHANGED <<exit, slot, bounded>>
WorkerKill(s) == /\ s \in Signalable /\ stamp[s] # "none" /\ signals' = {s}
                 /\ UNCHANGED <<exit, slot, stamp, bounded>>
Observe(s) == /\ slot[s] \in {"owned", "unconfirmed"}
              /\ \E result \in {"reaped", "unconfirmed"} :
                    slot' = [slot EXCEPT ![s] = result]
              /\ signals' = {} /\ UNCHANGED <<exit, stamp, bounded>>
Release(s) == /\ slot[s] \in {"reaped", "unconfirmed"}
              /\ slot' = [slot EXCEPT ![s] = "empty"]
              /\ stamp' = [stamp EXCEPT ![s] = "none"] /\ signals' = {}
              /\ UNCHANGED <<exit, bounded>>

BeginExit == /\ exit = "open" /\ exit' = "grace"
             /\ signals' = {s \in Signalable : stamp[s] = "none"}
             /\ stamp' = [s \in Slots |-> IF s \in signals' THEN "atExit" ELSE stamp[s]]
             /\ UNCHANGED <<slot, bounded>>
KillAt == /\ exit = "grace" /\ ~Joined /\ exit' = "confirm"
          /\ signals' = Signalable /\ UNCHANGED <<slot, stamp, bounded>>
FinishAt == /\ exit = "confirm" /\ ~Joined /\ exit' = "timedOut"
            /\ slot' = [s \in Slots |-> IF s \in Signalable THEN "unconfirmed" ELSE slot[s]]
            /\ signals' = {} /\ UNCHANGED <<stamp, bounded>>
ReturnJoined == /\ exit \in {"grace", "confirm"} /\ Joined /\ exit' = "drained"
                /\ signals' = {} /\ UNCHANGED <<slot, stamp, bounded>>
Next == BeginExit \/ KillAt \/ FinishAt \/ ReturnJoined
        \/ (\E g \in Guards : Acquire(g) \/ DropBounded(g))
        \/ (\E s \in Slots : Spawn(s) \/ Stop(s) \/ WorkerKill(s) \/ Observe(s) \/ Release(s))
        \/ (exit \in {"drained", "timedOut"} /\ Joined /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

SignalOnlyOwned == [][signals' \subseteq Signalable]_vars
AdmissionClosed == [][exit # "open" => Held' \subseteq Held /\ liveGuards' \subseteq liveGuards]_vars
StopTimePreserved == [][\A s \in Held \cap Held' :
    (stamp[s] # "none" \/ slot'[s] = "reaped") => stamp'[s] = stamp[s]]_vars
TimeoutIsNotJoin == [][exit # "timedOut" /\ exit' = "timedOut" =>
    exit = "confirm" /\ ~Joined /\ Held' = Held /\ bounded' = bounded /\
    {s \in Slots : slot'[s] = "reaped"} = {s \in Slots : slot[s] = "reaped"}]_vars
JoinPreservesOwners == [][exit # "drained" /\ exit' = "drained" =>
    Joined /\ UNCHANGED <<slot, bounded>>]_vars
GuardCount == boundedRunning = Cardinality(liveGuards)
ExitResult == /\ (exit = "drained" => Held = {} /\ liveGuards = {})
              /\ (exit = "timedOut" => Signalable = {})
=============================================================================
