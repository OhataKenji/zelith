--------------------------- MODULE StoreAdmission ---------------------------
EXTENDS Naturals
CONSTANT Clients, Roots
VARIABLES readers, walReady, target, phase, owner, disk, writes
vars == <<readers, walReady, target, phase, owner, disk, writes>>

\* src-tauri/src/store/database.rs: Store::connect takes static ACCESS before
\* inspecting *any* root. _access lives in Store through the caller's SQL.
\* Each client can request a read or a write. Only a current WAL database
\* without a rollback journal admits a direct read. Other opens use the
\* durable path, including first reads that require initialization.
\* disk records the schema state of zelith.db. Physical WAL contents, checkpoints,
\* other processes and crashes are outside this model. "orphan" means an
\* absent main file with a WAL, SHM or journal.
\* Only user_version selects the upgrade path. DDL is not an input.
\* "initial" creates v3. Each pending stage upgrades its named version.
\* The v5 stage adds the nullable failed_test_count column for v6.
RejectBeforeSync == {"orphan", "empty", "tooOld", "newer"}
Pending == {"v3", "v4", "v5"}
DiskKinds == RejectBeforeSync \cup Pending \cup {"absent", "current"}
Stages == Pending \cup {"initial"}
Holding == Stages \cup {"inspect", "read", "synchronous", "commit", "configure", "use"}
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
    /\ CASE phase[c] = "initial" -> SetPhase(c,"v3")
         [] phase[c] = "v3" -> SetPhase(c,"v4")
         [] phase[c] = "v4" -> SetPhase(c,"v5")
         [] phase[c] = "v5" -> SetPhase(c,"commit")
         [] phase[c] = "configure" -> SetPhase(c,"use")
         [] OTHER -> FALSE
    /\ UNCHANGED <<disk, owner, writes>>
\* Schema and user_version commit together before WAL setup and sync.
Commit(c,d) == /\ phase[c] = "commit"
               /\ disk' = [disk EXCEPT ![d] = "current"] /\ SetPhase(c,"configure")
               /\ UNCHANGED <<owner, writes>>
Finish(c,p) == SetPhase(c,p) /\ owner' = "none"
Use(c,d) == /\ phase[c] \in {"read", "use"} /\ Finish(c,"ok")
            /\ writes' = IF c \in readers THEN writes ELSE [writes EXCEPT ![d] = @ \cup {c}]
            /\ UNCHANGED disk
Fail(c) == /\ phase[c] \in Holding /\ Finish(c,"error") /\ UNCHANGED <<disk, writes>>
Proceed(c,d) == OpenReader(c,d) \/ Inspect(c,d) \/ Prepare(c,d)
             \/ Advance(c) \/ Commit(c,d) \/ Use(c,d)
\* SQLite can leave the mode unchanged. Failures before WAL setup leave
\* readiness intact. A later sync failure can fail from "use" before SQL.
Step(c) == /\ UNCHANGED <<target,readers>>
           /\ (Acquire(c) \/ (owner = c /\ (Proceed(c,target[c]) \/ Fail(c))))
           /\ IF phase[c] = "configure" /\ phase'[c] = "use"
              THEN walReady' \in {walReady, walReady \cup {target[c]}}
              ELSE UNCHANGED walReady
Done == \A c \in Clients : phase[c] \in Final
Next == (\E c \in Clients : Step(c)) \/ (Done /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

ReaderSafety ==
    /\ walReady \subseteq Databases
    /\ \A c \in Clients :
        /\ (phase[c] = "read" => Direct(c,target[c]))
        /\ (c \in readers => c \notin writes[target[c]])
GuardLifetime == {c \in Clients : phase[c] \in Holding} =
                 (IF owner = "none" THEN {} ELSE {owner})
VersionBeforeSync == \A c \in Clients :
    phase[c] = "synchronous" => disk[target[c]] # "newer"
MustReject(c) == phase[c] = "inspect" /\ disk[target[c]] \in RejectBeforeSync
\* A second client can retry after a failed upgrade. Success still depends
\* on the environment, so check availability rather than eventual success.
CanProceed == \A c \in Clients :
    phase[c] \in Holding /\ ~MustReject(c)
    => ENABLED Proceed(c,target[c])
OnlyCurrentUse == \A c \in Clients :
    phase[c] \in {"configure", "use", "ok"} => disk[target[c]] = "current"
CommittedExactlyOnce == \A d \in Roots :
    writes[d] = {c \in Clients \ readers : target[c] = d /\ phase[c] = "ok"}
\* Start at the first missing stage and apply each remaining stage in order.
UpgradeOrder == [][\A c \in Clients :
    LET p == phase[c]
        q == phase'[c]
    IN q # "error" =>
        IF p = "synchronous" THEN <<disk[target[c]], q>> \in
            {<<"empty","initial">>, <<"v3","v3">>, <<"v4","v4">>,
             <<"v5","v5">>, <<"current","configure">>}
        ELSE (p \in Stages \/ q \in Stages) => <<p, q>> \in
            {<<"initial","v3">>, <<"v3","v4">>, <<"v4","v5">>, <<"v5","commit">>}]_vars
AtomicSchemaChange == [][\A d \in Roots : disk'[d] # disk[d] =>
    \E c \in Clients : owner = c /\ target[c] = d /\
       (\/ phase[c] = "inspect" /\ disk[d] = "absent"
           /\ disk'[d] = "empty" /\ phase'[c] = "synchronous"
        \/ phase[c] = "commit" /\ disk[d] \in (Pending \cup {"empty"})
           /\ disk'[d] = "current" /\ phase'[c] = "configure")]_vars
FailedUpgradeRollsBack == [][\A c \in Clients :
    phase[c] \in (Stages \cup {"commit"}) /\ phase'[c] = "error"
    => UNCHANGED <<disk, writes>>]_vars
RefuseInvalid == [][\A c \in Clients :
    MustReject(c) => phase'[c] = "error" /\ UNCHANGED disk]_vars
\* Finite non-recurring clients, assuming local operations eventually step.
AllReleased == <>(Done /\ owner = "none")
=============================================================================
