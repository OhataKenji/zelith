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
Rejected == {"orphan", "empty", "older", "newer", "badShape"}
DiskKinds == Rejected \cup {"absent", "v3", "v4", "v5"}
Holding == {"inspect", "fresh", "stage3", "stage4", "stage5", "validated",
            "configure", "use"}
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
         [] disk[d] = "v3" -> UNCHANGED disk /\ SetPhase(c,"stage3")
         [] disk[d] = "v4" -> UNCHANGED disk /\ SetPhase(c,"stage4")
         [] disk[d] = "v5" -> UNCHANGED disk /\ SetPhase(c,"configure")
         [] OTHER -> FALSE
    /\ UNCHANGED <<owner, writes>>
\* Stages are private to the transaction. A failure discards them, leaving
\* the original schema (or an empty file after exclusive creation).
Advance(c) ==
    /\ CASE phase[c] = "fresh" -> SetPhase(c,"stage3")
         [] phase[c] = "stage3" -> SetPhase(c,"stage4")
         [] phase[c] = "stage4" -> SetPhase(c,"stage5")
         [] phase[c] = "stage5" -> SetPhase(c,"validated")
         [] phase[c] = "configure" -> SetPhase(c,"use")
         [] OTHER -> FALSE
    /\ UNCHANGED <<disk, owner, writes>>
\* Schema and user_version commit together before WAL setup and sync.
Commit(c,d) == /\ phase[c] = "validated"
               /\ disk' = [disk EXCEPT ![d] = "v5"] /\ SetPhase(c,"configure")
               /\ UNCHANGED <<owner, writes>>
Finish(c,p) == SetPhase(c,p) /\ owner' = "none"
Use(c,d) == /\ phase[c] = "use" /\ Finish(c,"ok")
            /\ writes' = [writes EXCEPT ![d] = @ \cup {c}] /\ UNCHANGED disk
Fail(c) == /\ phase[c] \in Holding /\ Finish(c,"error") /\ UNCHANGED <<disk, writes>>
Step(c) == /\ UNCHANGED target
           /\ (Acquire(c) \/
               (owner = c /\ (Inspect(c,target[c]) \/ Advance(c) \/ Commit(c,target[c]) \/
                              Use(c,target[c]) \/ Fail(c))))
Done == \A c \in Clients : phase[c] \in Final
Next == (\E c \in Clients : Step(c)) \/ (Done /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

GuardLifetime == {c \in Clients : phase[c] \in Holding} =
                 (IF owner = "none" THEN {} ELSE {owner})
OnlyValidatedUse == \A c \in Clients :
    phase[c] \in {"configure", "use"} => disk[target[c]] = "v5"
CommittedExactlyOnce == \A d \in Roots :
    writes[d] = {c \in Clients : target[c] = d /\ phase[c] = "ok"}
AtomicSchemaChange == [][\A d \in Roots : disk'[d] # disk[d] =>
    \E c \in Clients : owner = c /\ target[c] = d /\
       (\/ phase[c] = "inspect" /\ disk[d] = "absent"
           /\ disk'[d] = "empty" /\ phase'[c] = "fresh"
        \/ phase[c] = "validated" /\ disk[d] \in {"empty","v3","v4"}
           /\ disk'[d] = "v5" /\ phase'[c] = "configure")]_vars
RefuseInvalid == [][\A c \in Clients :
    phase[c] = "inspect" /\ disk[target[c]] \in Rejected
    => phase'[c] = "error" /\ UNCHANGED disk]_vars
\* Finite non-recurring clients, assuming local operations eventually step.
AllReleased == <>(Done /\ owner = "none")
=============================================================================
