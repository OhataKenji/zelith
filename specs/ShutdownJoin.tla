---------------------------- MODULE ShutdownJoin ----------------------------
\* Two reusable invocation slots, a modules guard, and one shutdown clock.
\* "Joined" refers to releasing the entries, not an OS join or signal delivery.
\* A successful owned-group KILL is never repeated. A PTY read failure is
\* observed once and does not advance the explicit stop phase.
CONSTANT Slots
VARIABLES exit, slot, moduleBusy, accepted, captured, signals
vars == <<exit, slot, moduleBusy, accepted, captured, signals>>
Held == {s \in Slots : slot[s] # "empty"}
Running == {s \in Slots : slot[s] = "running"}
Grace == {s \in Slots : slot[s] = "interrupt"}
Confirming == {s \in Slots : slot[s] = "confirm"}
Signalable == Running \cup Grace \cup Confirming
Joined == Held = {} /\ ~moduleBusy
NoSignal == [int |-> {}, kill |-> {}, foreground |-> {}, requested |-> {}, timeout |-> {}]
Init == /\ exit = "open" /\ moduleBusy = FALSE /\ signals = NoSignal
        /\ accepted = {} /\ captured = {}
        /\ slot = [s \in Slots |-> "empty"]

Spawn(s) == /\ exit = "open" /\ s \notin Held
            /\ slot' = [slot EXCEPT ![s] = "running"] /\ signals' = NoSignal
            /\ UNCHANGED <<exit, moduleBusy, accepted, captured>>
Acquire == /\ exit = "open" /\ ~moduleBusy /\ moduleBusy' = TRUE /\ signals' = NoSignal
           /\ UNCHANGED <<exit, slot, accepted, captured>>
DropModule == /\ moduleBusy /\ moduleBusy' = FALSE /\ signals' = NoSignal
              /\ UNCHANGED <<exit, slot, accepted, captured>>
Stop(requester, s) == /\ requester = s /\ s \in Running
           /\ slot' = [slot EXCEPT ![s] = "interrupt"]
           /\ signals' = [NoSignal EXCEPT !.int = {s}, !.requested = {requester}]
           /\ UNCHANGED <<exit, moduleBusy, accepted, captured>>
RequestKill(requested, targets, explicit) ==
    /\ \E delivered \in SUBSET targets : accepted' = accepted \cup delivered
    /\ slot' = [s \in Slots |-> IF s \in explicit THEN "confirm" ELSE slot[s]]
    /\ signals' = [NoSignal EXCEPT !.kill = targets, !.foreground = explicit, !.requested = requested]
ReadFailure(s) == /\ s \in (Running \cup Grace) \ captured
              /\ RequestKill({s}, {s} \ accepted, {})
              /\ captured' = captured \cup {s}
              /\ UNCHANGED <<exit, moduleBusy>>
WorkerKill(s) == /\ exit = "open" /\ s \in Grace
                 /\ RequestKill({s}, {s} \ accepted, {s})
                 /\ UNCHANGED <<exit, moduleBusy, captured>>
Observe(s) == /\ \/ /\ s \in Signalable \/ slot[s] = "unconfirmed"
                    /\ slot' = [slot EXCEPT ![s] = "reaped"]
                 \/ /\ s \in Signalable
                    /\ slot' = [slot EXCEPT ![s] = "unconfirmed"]
              /\ signals' = NoSignal /\ UNCHANGED <<exit, moduleBusy, accepted, captured>>
WorkerTimeout(s) == /\ exit = "open" /\ s \in Confirming
                    /\ slot' = [slot EXCEPT ![s] = "unconfirmed"]
                    /\ signals' = [NoSignal EXCEPT !.timeout = {s}]
                    /\ UNCHANGED <<exit, moduleBusy, accepted, captured>>
Release(s) == /\ slot[s] \in {"reaped", "unconfirmed"}
              /\ slot' = [slot EXCEPT ![s] = "empty"]
              /\ signals' = NoSignal
              /\ accepted' = accepted \ {s} /\ captured' = captured \ {s}
              /\ UNCHANGED <<exit, moduleBusy>>

BeginExit == /\ exit = "open" /\ exit' = "grace"
             /\ signals' = [NoSignal EXCEPT !.int = Running, !.requested = Signalable]
             /\ slot' = [s \in Slots |-> IF s \in Running THEN "interrupt" ELSE slot[s]]
             /\ UNCHANGED <<moduleBusy, accepted, captured>>
KillAt == /\ exit = "grace" /\ ~Joined /\ exit' = "confirm"
          /\ RequestKill(Signalable, Signalable \ accepted, Grace)
          /\ UNCHANGED <<moduleBusy, captured>>
FinishAt == /\ exit = "confirm" /\ ~Joined /\ exit' = "timedOut"
            /\ slot' = [s \in Slots |-> IF s \in Signalable THEN "unconfirmed" ELSE slot[s]]
            /\ signals' = NoSignal /\ UNCHANGED <<moduleBusy, accepted, captured>>
ReturnJoined == /\ exit \in {"grace", "confirm"} /\ Joined /\ exit' = "drained"
                /\ signals' = NoSignal /\ UNCHANGED <<slot, moduleBusy, accepted, captured>>
Next == Acquire \/ DropModule \/ BeginExit \/ KillAt \/ FinishAt \/ ReturnJoined
        \/ (\E s \in Slots : Spawn(s) \/ ReadFailure(s) \/ WorkerKill(s) \/ Observe(s) \/ Release(s)
                             \/ WorkerTimeout(s))
        \/ (\E requester, s \in Slots : Stop(requester, s))
        \/ (exit \in {"drained", "timedOut"} /\ Joined /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

SignalOnlyOwned == [][signals'.int \cup signals'.kill \cup signals'.foreground \subseteq Signalable]_vars
SignalWithinRequest ==
    [][signals'.int \cup signals'.kill \cup signals'.foreground \subseteq signals'.requested]_vars
ReleaseAfterRevoke == [][Signalable \subseteq Held']_vars
AdmissionClosed == [][exit # "open" => Held' \subseteq Held /\ (moduleBusy' => moduleBusy)]_vars
KillOnce ==
    [][/\ signals'.kill \cap accepted = {}
       /\ signals'.kill \subseteq ((captured' \ captured) \cup signals'.foreground \cup
            (IF exit = "grace" /\ exit' = "confirm" THEN Signalable ELSE {}))]_vars
ForegroundOnEscalation == [][signals'.foreground = Grace \cap Confirming']_vars
ReadFailurePreservesStopPhase ==
    [][~(captured' \subseteq captured) => UNCHANGED slot /\ signals'.foreground = {}]_vars
ShutdownCompletesRequests ==
    [][exit = "grace" /\ exit' = "confirm" => signals'.kill = (Signalable \ accepted)
                                             /\ signals'.foreground = Grace]_vars
NoWorkerDeadlineDuringExit ==
    [][exit # "open" => signals'.timeout = {} /\
        (signals'.foreground # {} => exit = "grace" /\ exit' = "confirm")]_vars
TimeoutIsNotJoin == [][exit # "timedOut" /\ exit' = "timedOut" =>
    exit = "confirm" /\ ~Joined /\ Held' = Held /\ moduleBusy' = moduleBusy /\
    {s \in Slots : slot'[s] = "reaped"} = {s \in Slots : slot[s] = "reaped"}]_vars
ExitResult == /\ (exit = "drained" => Joined)
              /\ (exit = "timedOut" => Signalable = {})
=============================================================================
