--------------------------- MODULE StoreAdmission ---------------------------
EXTENDS Naturals
CONSTANT Clients, Roots
VARIABLES readers, walReady, target, phase, owner, disk, writes
vars == <<readers, walReady, target, phase, owner, disk, writes>>

\* src-tauri/src/store/database.rs: Store::connect takes static ACCESS before
\* inspecting *any* root. Only Analytics may release the guard during SQL.
\* All closes hold the guard so WAL deletion cannot race with a file check.
\* Each client can request a read or a write. Only a current WAL database
\* without a rollback journal admits a direct read. Other opens use the
\* durable path, including first reads that require initialization.
\* disk records the schema state of zelith.db. Physical WAL contents, checkpoints,
\* other processes and crashes are outside this model. "orphan" means an
\* absent main file with a WAL, SHM or journal.
\* Only user_version selects the upgrade path. DDL is not an input.
\* "initial" creates the first schema. "multiple" and "last" represent
\* several pending upgrades and one pending upgrade, regardless of version.
RejectBeforeSync == {"orphan", "empty", "tooOld", "newer"}
Pending == {"multiple", "last"}
DiskKinds == RejectBeforeSync \cup Pending \cup {"absent", "current"}
Stages == Pending \cup {"initial"}
Active == Stages \cup {"inspect", "read", "synchronous", "commit", "configure", "use"}
Holding == Active \cup {"closing", "cleanup"}
Final == {"ok", "error"}
Databases == {d \in Roots : disk[d] \notin {"absent", "empty", "orphan"}}
Init == /\ readers \in SUBSET Clients
        /\ target \in [Clients -> Roots]
        /\ phase = [c \in Clients |-> "waiting"]
        /\ owner = "none" /\ disk \in [Roots -> DiskKinds]
        /\ walReady \in SUBSET Databases
        /\ writes = [d \in Roots |-> {}]

SetPhase(c,p) == phase' = [phase EXCEPT ![c] = p]
Acquire(c) == /\ phase[c] = "waiting" /\ owner = "none"
              /\ owner' = c /\ SetPhase(c,"inspect") /\ UNCHANGED <<disk, writes>>
\* Read user_version before PRAGMA synchronous=FULL can load the schema.
Direct(c,d) == c \in readers /\ d \in walReady /\ disk[d] = "current"
OpenReader(c,d) == /\ phase[c] = "inspect" /\ Direct(c,d)
                   /\ SetPhase(c,"read") /\ UNCHANGED <<owner, disk, writes>>
Inspect(c,d) ==
    /\ ~Direct(c,d)
    /\ phase[c] = "inspect"
    /\ disk[d] \notin RejectBeforeSync
    /\ disk' = IF disk[d] = "absent" THEN [disk EXCEPT ![d] = "empty"] ELSE disk
    /\ SetPhase(c,"synchronous")
    /\ UNCHANGED <<owner, writes>>
\* Only exclusive creation reaches this step with an empty file. Old
\* versions are re-read under the writer lock.
Prepare(c,d) ==
    /\ phase[c] = "synchronous"
    /\ CASE disk[d] = "empty" -> SetPhase(c,"initial")
         [] disk[d] \in Pending -> SetPhase(c,disk[d])
         [] disk[d] = "current" -> SetPhase(c,"configure")
         [] OTHER -> FALSE
    /\ UNCHANGED <<disk, owner, writes>>
\* Stages are private to the transaction. A failure discards them, leaving
\* the original schema (or an empty file after exclusive creation).
Advance(c) ==
    /\ CASE phase[c] = "initial" -> SetPhase(c,"multiple")
         [] phase[c] = "multiple" -> SetPhase(c,"last")
         [] phase[c] = "last" -> SetPhase(c,"commit")
         [] phase[c] = "configure" -> SetPhase(c,"use")
         [] OTHER -> FALSE
    /\ UNCHANGED <<disk, owner, writes>>
\* Schema and user_version commit together before WAL setup and sync.
Commit(c,d) == /\ phase[c] = "commit"
               /\ disk' = [disk EXCEPT ![d] = "current"] /\ SetPhase(c,"configure")
               /\ UNCHANGED <<owner, writes>>
Use(c,d) == /\ phase[c] \in {"read", "use"} /\ SetPhase(c,"closing")
            /\ writes' = IF c \in readers THEN writes ELSE [writes EXCEPT ![d] = @ \cup {c}]
            /\ UNCHANGED <<disk, owner>>
\* A direct reader may instead run Analytics. The read transaction ends
\* before taking ACCESS again to close, including on a query error.
BeginAnalytics(c) == /\ phase[c] = "read" /\ SetPhase(c,"aggregate")
                     /\ owner' = "none" /\ UNCHANGED <<disk, writes>>
EndAnalytics(c) == /\ phase[c] = "aggregate" /\ owner = "none"
                   /\ owner' = c /\ (SetPhase(c,"closing") \/ SetPhase(c,"cleanup"))
                   /\ UNCHANGED <<disk, writes>>
Fail(c) == /\ phase[c] \in Active /\ SetPhase(c,"cleanup") /\ UNCHANGED <<owner, disk, writes>>
\* On an error, close any connection opened before the failure.
Release(c) == /\ phase[c] \in {"closing", "cleanup"}
              /\ SetPhase(c, IF phase[c] = "closing" THEN "ok" ELSE "error")
              /\ owner' = "none" /\ UNCHANGED <<disk, writes>>
Proceed(c,d) == OpenReader(c,d) \/ Inspect(c,d) \/ Prepare(c,d)
             \/ Advance(c) \/ Commit(c,d) \/ Use(c,d) \/ BeginAnalytics(c) \/ Release(c)
\* SQLite can leave the mode unchanged. Failures before WAL setup leave
\* readiness intact. A later sync failure can fail from "use" before SQL.
Step(c) == /\ UNCHANGED <<target,readers>>
           /\ (Acquire(c) \/ EndAnalytics(c) \/ (owner = c /\ (Proceed(c,target[c]) \/ Fail(c))))
           /\ IF phase[c] = "configure" /\ phase'[c] = "use"
              THEN walReady' \in {walReady, walReady \cup {target[c]}}
              ELSE UNCHANGED walReady
Done == \A c \in Clients : phase[c] \in Final
Next == (\E c \in Clients : Step(c)) \/ (Done /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

ReaderSafety ==
    /\ walReady \subseteq Databases
    /\ \A c \in Clients :
        /\ (phase[c] \in {"read", "aggregate"} => Direct(c,target[c]))
        /\ (c \in readers => c \notin writes[target[c]])
GuardLifetime == {c \in Clients : phase[c] \in Holding} =
                 (IF owner = "none" THEN {} ELSE {owner})
UnlockOrder == [][\A c \in Clients :
    owner = c /\ owner' # c => <<phase[c], phase'[c]>> \in
        {<<"read", "aggregate">>, <<"closing", "ok">>, <<"cleanup", "error">>}]_vars
\* A same-root writer can advance through successful close without taking
\* a step of the aggregate, provided no other client owns ACCESS.
WriterDuringAnalytics == \A r \in readers, w \in Clients \ readers :
    phase[r] = "aggregate" /\ target[r] = target[w] /\ owner \in {"none", w}
    /\ phase[w] \notin (Final \cup {"cleanup"})
    => ENABLED (Step(w) /\ phase'[w] # "cleanup")
VersionBeforeSync == \A c \in Clients :
    phase[c] = "synchronous" => disk[target[c]] # "newer"
MustReject(c) == phase[c] = "inspect" /\ disk[target[c]] \in RejectBeforeSync
\* A second client can retry after a failed upgrade. Success still depends
\* on the environment, so check availability rather than eventual success.
CanProceed == \A c \in Clients :
    phase[c] \in Holding /\ ~MustReject(c)
    => ENABLED Proceed(c,target[c])
OnlyCurrentUse == \A c \in Clients :
    phase[c] \in {"configure", "use", "closing", "ok"} => disk[target[c]] = "current"
CommittedExactlyOnce == \A d \in Roots :
    writes[d] = {c \in Clients \ readers : target[c] = d /\ phase[c] \in {"closing", "ok"}}
\* Start at the first missing stage and apply each remaining stage in order.
UpgradeOrder == [][\A c \in Clients :
    LET p == phase[c]
        q == phase'[c]
    IN q # "cleanup" =>
        IF p = "synchronous" THEN <<disk[target[c]], q>> \in
            {<<"empty","initial">>, <<"multiple","multiple">>,
             <<"last","last">>, <<"current","configure">>}
        ELSE (p \in Stages \/ q \in Stages) => <<p, q>> \in
            {<<"initial","multiple">>, <<"multiple","last">>, <<"last","commit">>}]_vars
AtomicSchemaChange == [][\A d \in Roots : disk'[d] # disk[d] =>
    \E c \in Clients : owner = c /\ target[c] = d /\
       (\/ phase[c] = "inspect" /\ disk[d] = "absent"
           /\ disk'[d] = "empty" /\ phase'[c] = "synchronous"
        \/ phase[c] = "commit" /\ disk[d] \in (Pending \cup {"empty"})
           /\ disk'[d] = "current" /\ phase'[c] = "configure")]_vars
FailedUpgradeRollsBack == [][\A c \in Clients :
    phase[c] \in (Stages \cup {"commit"}) /\ phase'[c] = "cleanup"
    => UNCHANGED <<disk, writes>>]_vars
RefuseInvalid == [][\A c \in Clients :
    MustReject(c) => phase'[c] = "cleanup" /\ UNCHANGED disk]_vars
\* Finite non-recurring clients, assuming local operations eventually step.
AllReleased == <>(Done /\ owner = "none")
=============================================================================
