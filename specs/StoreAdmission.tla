--------------------------- MODULE StoreAdmission ---------------------------
EXTENDS Naturals
CONSTANT Clients, Roots
VARIABLES readers, walReady, target, phase, owner, disk, writes
vars == <<readers, walReady, target, phase, owner, disk, writes>>

\* Store::connect in store/database.rs probes for a current WAL database
\* without a rollback journal. Otherwise initialization takes a mutex and
\* checks the files again. Caller SQL and close run outside this mutex.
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
Holding == Stages \cup {"inspect", "synchronous", "commit", "configure"}
Final == {"ok", "error"}
Databases == {d \in Roots : disk[d] \notin {"absent", "empty", "orphan"}}
Init == /\ readers \in SUBSET Clients
        /\ target \in [Clients -> Roots]
        /\ phase = [c \in Clients |-> "probe"]
        /\ owner = "none" /\ disk \in [Roots -> DiskKinds]
        /\ walReady \in SUBSET Databases
        /\ writes = [d \in Roots |-> {}]

SetPhase(c,p) == phase' = [phase EXCEPT ![c] = p]
Direct(d) == d \in walReady /\ disk[d] = "current"
Probe(c,d) == /\ phase[c] = "probe"
              /\ SetPhase(c, IF Direct(d) THEN "use" ELSE "waiting")
              /\ UNCHANGED <<owner, disk, writes>>
Acquire(c) == /\ phase[c] = "waiting" /\ owner = "none"
              /\ owner' = c /\ SetPhase(c,"inspect") /\ UNCHANGED <<disk, writes>>
\* An empty file observed by the probe may belong to a creator. Reject it
\* only if it is still empty after acquiring the initialization mutex.
Inspect(c,d) ==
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
         [] OTHER -> FALSE
    /\ UNCHANGED <<disk, owner, writes>>
\* Schema and user_version commit together before WAL setup.
Commit(c,d) == /\ phase[c] = "commit"
               /\ disk' = [disk EXCEPT ![d] = "current"] /\ SetPhase(c,"configure")
               /\ UNCHANGED <<owner, writes>>
\* SQLite may leave the journal mode unchanged. The initialization mutex
\* is released even when WAL setup fails after a successful schema commit.
Configure(c,d) == /\ phase[c] = "configure" /\ SetPhase(c,"use")
                  /\ walReady' \in {walReady, walReady \cup {d}}
                  /\ owner' = "none" /\ UNCHANGED <<disk, writes>>
\* SQLite commits are atomic. Busy and I/O errors are possible via Fail.
Use(c,d) == /\ phase[c] = "use" /\ SetPhase(c,"closing")
            /\ writes' = IF c \in readers THEN writes ELSE [writes EXCEPT ![d] = @ \cup {c}]
            /\ UNCHANGED <<disk, owner>>
Close(c) == /\ phase[c] = "closing" /\ SetPhase(c,"ok")
            /\ UNCHANGED <<disk, owner, writes>>
Fail(c) == /\ phase[c] \in Holding \cup {"probe","use"} /\ SetPhase(c,"error")
           /\ owner' = IF owner = c THEN "none" ELSE owner
           /\ UNCHANGED <<disk, writes>>
Proceed(c,d) ==
    \/ /\ UNCHANGED walReady
       /\ (Probe(c,d) \/ Acquire(c) \/ Use(c,d) \/ Close(c)
           \/ (owner = c /\ (Inspect(c,d) \/ Prepare(c,d) \/ Advance(c) \/ Commit(c,d))))
    \/ owner = c /\ Configure(c,d)
Step(c) == /\ UNCHANGED <<target,readers>>
           /\ (Proceed(c,target[c]) \/ (Fail(c) /\ UNCHANGED walReady))
Done == \A c \in Clients : phase[c] \in Final
Next == (\E c \in Clients : Step(c)) \/ (Done /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

ReaderSafety == /\ walReady \subseteq Databases
                /\ \A c \in readers : c \notin writes[target[c]]
GuardLifetime == {c \in Clients : phase[c] \in Holding} =
                 (IF owner = "none" THEN {} ELSE {owner})
\* For both reads and writes, the application permits a direct open, SQL
\* and close even if another client is active. SQLite may still report busy.
ConcurrentUse == \A c \in Clients :
    /\ (phase[c] = "probe" /\ Direct(target[c])
        => ENABLED (Step(c) /\ phase'[c] = "use"))
    /\ (phase[c] \in {"use","closing"}
        => ENABLED (Step(c) /\ phase'[c] # "error"))
Admission == [][\A c \in Clients :
    phase[c] # "use" /\ phase'[c] = "use" =>
        (phase[c] = "probe" /\ Direct(target[c])) \/ phase[c] = "configure"]_vars
DirectReaderPreservesStore == [][\A c \in readers :
    phase[c] = "probe" /\ phase'[c] = "use" =>
        /\ disk[target[c]] = "current" /\ target[c] \in walReady
        /\ UNCHANGED <<disk, owner, writes, walReady>>]_vars
VersionBeforeSync == \A c \in Clients :
    phase[c] = "synchronous" => disk[target[c]] # "newer"
MustReject(c) == phase[c] = "inspect" /\ disk[target[c]] \in RejectBeforeSync
\* A second client can retry after a failed upgrade. Success still depends
\* on the environment, so check availability rather than eventual success.
CanProceed == \A c \in Clients :
    (phase[c] = "probe" \/ (phase[c] = "waiting" /\ owner = "none")
     \/ (phase[c] \in Holding /\ ~MustReject(c)))
    => ENABLED Proceed(c,target[c])
OnlyCurrentUse == \A c \in Clients :
    phase[c] \in {"configure", "use", "closing", "ok"} => disk[target[c]] = "current"
CommittedExactlyOnce == \A d \in Roots :
    writes[d] = {c \in Clients \ readers : target[c] = d /\ phase[c] \in {"closing", "ok"}}
\* Start at the first missing stage and apply each remaining stage in order.
UpgradeOrder == [][\A c \in Clients :
    LET p == phase[c]
        q == phase'[c]
    IN p # q /\ q # "error" =>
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
    phase[c] \in (Stages \cup {"commit"}) /\ phase'[c] = "error"
    => UNCHANGED <<disk, writes>>]_vars
RefuseInvalid == [][\A c \in Clients :
    MustReject(c) /\ phase[c] # phase'[c] => phase'[c] = "error" /\ UNCHANGED <<disk, walReady, writes>>]_vars
\* Finite non-recurring clients, assuming local operations eventually step.
AllReleased == <>(Done /\ owner = "none")
=============================================================================
