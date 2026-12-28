------------------------ MODULE DiagnosticRetention ------------------------
EXTENDS Naturals, Sequences, FiniteSets
\* runner.rs: remember_diagnostic before InvocationGuard::drop. lib.rs:
\* load_invocation_history checks saved IDs without the core lock, then
\* retires diagnostics and returns the remainder for the requesting workspace.
\* Two sibling workspaces, three terminal lifetimes (two reuse an id, never
\* while both are live); cache bound two instead of 32. One in-flight history
\* read checks a snapshot of local IDs independently of the list window.
\* Any subset may be saved, or the read may fail. Store results are
\* inputs, not a model of SQLite, pin/window selection or monotone saves.
\* Exit includes unknown wait status. Assume readable console; omit metadata,
\* 16 KiB tail bytes, failed tail I/O, UI ordering and delivery after reply.
Workspaces == {"A", "B"}
Keys == {<<"A", 1>>, <<"B", 1>>, <<"A", 2>>}
Records == Workspaces \X {1, 2}
EmptyRead == [ok |-> TRUE, ids |-> {}]
FailedRead == [ok |-> FALSE, ids |-> {}]
Bound == 2
VARIABLES worker, cache, read, fetched, reply
vars == <<worker, cache, read, fetched, reply>>
Members(q) == {q[i] : i \in 1..Len(q)}
Live == {k \in Keys : worker[k] \in {"running", "saving", "releasing"}}
Init == /\ worker = [k \in Keys |-> "new"] /\ cache = <<>>
        /\ read = "idle" /\ fetched = EmptyRead /\ reply = {}

Start(k) == /\ worker[k] = "new" /\ \A other \in Live : other[2] # k[2]
            /\ worker' = [worker EXCEPT ![k] = "running"]
            /\ UNCHANGED <<cache, read, fetched, reply>>
\* read_record is keyed by id but may return the sibling's record. Missing,
\* inaccessible store and no data dir all take the same retention path.
ProcessExit(k) ==
    /\ worker[k] = "running"
    /\ \E found \in {{}} \cup {{r} : r \in {r \in Records : r[2] = k[2]}} :
          worker' = [worker EXCEPT ![k] = IF k \in found THEN "releasing" ELSE "saving"]
    /\ UNCHANGED <<cache, read, fetched, reply>>
Remember(k) ==
    /\ worker[k] = "saving"
    /\ cache' = <<k>> \o (IF Len(cache) = Bound THEN SubSeq(cache, 1, Bound - 1) ELSE cache)
    /\ worker' = [worker EXCEPT ![k] = "releasing"]
    /\ UNCHANGED <<read, fetched, reply>>
Release(k) == /\ worker[k] = "releasing" /\ worker' = [worker EXCEPT ![k] = "done"]
              /\ UNCHANGED <<cache, read, fetched, reply>>

\* Choose the database reply at snapshot time. Workers may remember new
\* diagnostics before settlement takes the lock again.
LocalIds(w) == {k[2] : k \in {k \in Members(cache) : k[1] = w}}
Read(w) == /\ read = "idle" /\ read' = w
           /\ fetched' \in {FailedRead} \cup {[ok |-> TRUE, ids |-> s] : s \in SUBSET LocalIds(w)}
           /\ UNCHANGED <<worker, cache, reply>>
Settle == /\ read \in Workspaces
          /\ cache' = IF ~fetched.ok THEN cache
                      ELSE SelectSeq(cache, LAMBDA k : k[1] # read \/ k[2] \notin fetched.ids)
          /\ reply' = {k \in Members(cache') : k[1] = read}
          /\ read' = "idle" /\ fetched' = EmptyRead /\ UNCHANGED worker
Next == (\E k \in Keys : Start(k) \/ ProcessExit(k) \/ Remember(k) \/ Release(k))
        \/ (\E w \in Workspaces : Read(w)) \/ Settle
Spec == Init /\ [][Next]_vars

BoundedRetention == /\ Len(cache) <= Bound /\ Len(cache) = Cardinality(Members(cache))
                    /\ Members(cache) \subseteq {k \in Keys : worker[k] \in {"releasing", "done"}}
NewestFirst == [][\A k \in Members(cache') \ Members(cache) :
    cache'[1] = k /\ SubSeq(cache', 2, Len(cache')) = SubSeq(cache, 1, Len(cache') - 1)
    /\ Len(cache') = (IF Len(cache) < Bound THEN Len(cache) + 1 ELSE Bound)]_vars
SnapshotOnly == [][(read = "idle" /\ read' \in Workspaces) =>
    (\A id \in fetched'.ids : <<read', id>> \in Members(cache))]_vars
SettleExactly == [][(read \in Workspaces /\ read' = "idle") =>
    (\A k \in Keys :
        /\ (k \in Members(cache')) =
           (k \in Members(cache) /\ ~(fetched.ok /\ k[1] = read /\ k[2] \in fetched.ids))
        /\ (k \in reply') = (k \in Members(cache') /\ k[1] = read))
    ]_vars
=============================================================================
