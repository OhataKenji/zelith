---- MODULE Tracing ----
EXTENDS Integers
\* Development OTel propagation across Tauri IPC. Two frontend operations
\* run concurrently, each owning a distinct trace token (its operation id).
\* An operation issues one or two sequential IPC calls; each call's context
\* is captured at dispatch and re-entered when the blocking worker settles,
\* as record_frontend_span and the traceparent argument require. Emitted
\* span records are fire-and-forget exports whose outcome never gates
\* progress, and nothing is emitted while tracing is disabled. The captured
\* parent must name a span in the same trace: reading a shared "current
\* span" at settle time would parent one trace's span to another's.
VARIABLES enabled, phase, left, captured, emitted
vars == <<enabled, phase, left, captured, emitted>>
Ops == {"a", "b"}
Phases == {"idle", "ts", "ipc", "worker", "done"}
Parents == {"none"} \cup Ops
Outcomes == {"ok", "fail", "unavailable"}

Init == /\ enabled \in BOOLEAN
        /\ phase = [o \in Ops |-> "idle"]
        /\ left = [o \in Ops |-> 0]
        /\ captured = [o \in Ops |-> "none"]
        /\ emitted = {}

Start(o, n) == /\ phase[o] = "idle"
              /\ phase' = [phase EXCEPT ![o] = "ts"]
              /\ left' = [left EXCEPT ![o] = n]
              /\ UNCHANGED <<enabled, captured, emitted>>

\* The caller parentSpanId is fixed here; the worker must reuse this value,
\* not whatever parent is current when it settles.
Dispatch(o, p) == /\ phase[o] = "ts" /\ left[o] > 0
                 /\ p \in {"none", o}
                 /\ phase' = [phase EXCEPT ![o] = "ipc"]
                 /\ captured' = [captured EXCEPT ![o] = IF enabled THEN p ELSE "none"]
                 /\ UNCHANGED <<enabled, left, emitted>>

Cross(o) == /\ phase[o] = "ipc"
            /\ phase' = [phase EXCEPT ![o] = "worker"]
            /\ UNCHANGED <<enabled, left, captured, emitted>>

\* The remaining call count identifies an IPC within its operation.
\* Zero is reserved for the UI span, even when both spans have no parent.
Settle(o, x) == /\ phase[o] = "worker"
                /\ phase' = [phase EXCEPT ![o] = "ts"]
                /\ left' = [left EXCEPT ![o] = @ - 1]
                /\ emitted' = IF enabled
                               THEN emitted \cup
                                    {[op |-> o, call |-> left[o], parent |-> captured[o], out |-> x]}
                               ELSE emitted
                /\ UNCHANGED <<enabled, captured>>

\* The frontend work span is a root record emitted when the operation ends.
Finish(o, x) == /\ phase[o] = "ts" /\ left[o] = 0
                /\ phase' = [phase EXCEPT ![o] = "done"]
                /\ emitted' = IF enabled
                               THEN emitted \cup
                                    {[op |-> o, call |-> 0, parent |-> "none", out |-> x]}
                               ELSE emitted
                /\ UNCHANGED <<enabled, left, captured>>

Step(o) == \E n \in {1, 2} : Start(o, n)
           \/ (\E p \in {"none", o} : Dispatch(o, p))
           \/ Cross(o)
           \/ (\E x \in Outcomes : Settle(o, x) \/ Finish(o, x))
Next == (\E o \in Ops : Step(o)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars /\ \A o \in Ops : WF_vars(Step(o))

TypeOK == /\ enabled \in BOOLEAN
          /\ phase \in [Ops -> Phases]
          /\ left \in [Ops -> {0, 1, 2}]
          /\ captured \in [Ops -> Parents]
          /\ emitted \subseteq [op: Ops, call: 0..2, parent: Parents, out: Outcomes]
NoForeignParent == \A r \in emitted : r.parent = "none" \/ r.parent = r.op
SilentWhenDisabled == ~enabled => emitted = {}
Pending == \E o \in Ops : phase[o] # "done"
AllDone == Pending ~> ~Pending
CaptureParent == [][\A o \in Ops : \A p \in {"none", o} :
    enabled /\ Dispatch(o, p) => captured'[o] = p]_vars
RecordIPC == [][\A o \in Ops : enabled /\ left'[o] < left[o] =>
    \E x \in Outcomes : emitted' \ emitted =
        {[op |-> o, call |-> left[o], parent |-> captured[o], out |-> x]}]_vars
=============================================================================
