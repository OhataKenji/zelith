--------------------------- MODULE StoreAdmission ---------------------------
EXTENDS Naturals
CONSTANT Clients, Roots
VARIABLES target, phase, owner, disk, writes
vars == <<target, phase, owner, disk, writes>>

\* src-tauri/src/store/database.rs: Store::open takes static ACCESS before
\* inspecting *any* root. _access lives in Store through the caller's SQL.
\* One open and one representative write (refresh_workspace) per client.
\* disk records admission facts, not file bytes or journal mode. "orphan"
\* means absent main with any WAL/SHM/journal. "badShape" fails validation
\* despite a supported version. No other process, crash, or security proof.
\* "multiple" and "last" represent supported schemas with several pending
\* upgrades and just one pending upgrade. The exact release numbers vary.
Rejected == {"orphan", "empty", "tooOld", "newer", "badShape"}
Pending == {"multiple", "last"}
DiskKinds == Rejected \cup Pending \cup {"absent", "current"}
Holding == Pending \cup {"inspect", "fresh", "check", "validated", "configure", "use"}
Final == {"ok", "error"}
Init == /\ target \in [Clients -> Roots]
        /\ phase = [c \in Clients |-> "waiting"]
        /\ owner = "none" /\ disk \in [Roots -> DiskKinds]
        /\ writes = [d \in Roots |-> {}]

SetPhase(c,p) == phase' = [phase EXCEPT ![c] = p]
Acquire(c) == /\ phase[c] = "waiting" /\ owner = "none"
              /\ owner' = c /\ SetPhase(c,"inspect") /\ UNCHANGED <<disk, writes>>
\* A successful existing open includes checking its shape. For old schemas
\* this includes re-reading the version under the SQLite write lock.
Inspect(c,d) ==
    /\ phase[c] = "inspect"
    /\ CASE disk[d] = "absent" ->
                /\ disk' = [disk EXCEPT ![d] = "empty"] /\ SetPhase(c,"fresh")
         [] disk[d] \in Pending -> UNCHANGED disk /\ SetPhase(c,disk[d])
         [] disk[d] = "current" -> UNCHANGED disk /\ SetPhase(c,"configure")
         [] OTHER -> FALSE
    /\ UNCHANGED <<owner, writes>>
\* Stages are private to the transaction. A failure discards them, leaving
\* the original schema (or an empty file after exclusive creation).
Advance(c) ==
    /\ CASE phase[c] = "fresh" -> SetPhase(c,"multiple")
         [] phase[c] = "multiple" -> SetPhase(c,"last")
         [] phase[c] = "last" -> SetPhase(c,"check")
         [] phase[c] = "check" -> SetPhase(c,"validated")
         [] phase[c] = "configure" -> SetPhase(c,"use")
         [] OTHER -> FALSE
    /\ UNCHANGED <<disk, owner, writes>>
\* Schema and user_version commit together before WAL setup and sync.
Commit(c,d) == /\ phase[c] = "validated"
               /\ disk' = [disk EXCEPT ![d] = "current"] /\ SetPhase(c,"configure")
               /\ UNCHANGED <<owner, writes>>
Finish(c,p) == SetPhase(c,p) /\ owner' = "none"
Use(c,d) == /\ phase[c] = "use" /\ Finish(c,"ok")
            /\ writes' = [writes EXCEPT ![d] = @ \cup {c}] /\ UNCHANGED disk
Fail(c) == /\ phase[c] \in Holding /\ Finish(c,"error") /\ UNCHANGED <<disk, writes>>
Proceed(c,d) == Inspect(c,d) \/ Advance(c) \/ Commit(c,d) \/ Use(c,d)
Step(c) == /\ UNCHANGED target
           /\ (Acquire(c) \/ (owner = c /\ (Proceed(c,target[c]) \/ Fail(c))))
Done == \A c \in Clients : phase[c] \in Final
Next == (\E c \in Clients : Step(c)) \/ (Done /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

GuardLifetime == {c \in Clients : phase[c] \in Holding} =
                 (IF owner = "none" THEN {} ELSE {owner})
\* A second client can retry after a failed upgrade. Success still depends
\* on the environment, so check availability rather than eventual success.
CanProceed == \A c \in Clients :
    /\ phase[c] \in Holding
    /\ (phase[c] # "inspect" \/ disk[target[c]] \notin Rejected)
    => ENABLED Proceed(c,target[c])
OnlyValidatedUse == \A c \in Clients :
    phase[c] \in {"configure", "use"} => disk[target[c]] = "current"
CommittedExactlyOnce == \A d \in Roots :
    writes[d] = {c \in Clients : target[c] = d /\ phase[c] = "ok"}
AtomicSchemaChange == [][\A d \in Roots : disk'[d] # disk[d] =>
    \E c \in Clients : owner = c /\ target[c] = d /\
       (\/ phase[c] = "inspect" /\ disk[d] = "absent"
           /\ disk'[d] = "empty" /\ phase'[c] = "fresh"
        \/ phase[c] = "validated" /\ disk[d] \in (Pending \cup {"empty"})
           /\ disk'[d] = "current" /\ phase'[c] = "configure")]_vars
RefuseInvalid == [][\A c \in Clients :
    phase[c] = "inspect" /\ disk[target[c]] \in Rejected
    => phase'[c] = "error" /\ UNCHANGED disk]_vars
\* Finite non-recurring clients, assuming local operations eventually step.
AllReleased == <>(Done /\ owner = "none")
=============================================================================
