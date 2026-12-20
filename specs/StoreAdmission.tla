--------------------------- MODULE StoreAdmission ---------------------------
EXTENDS Naturals
CONSTANT Clients, Roots
VARIABLES target, phase, owner, disk, writes
vars == <<target, phase, owner, disk, writes>>

\* src-tauri/src/store/database.rs: Store::open takes static ACCESS before
\* inspecting *any* root. _access lives in Store through the caller's SQL.
\* One open and one representative write (refresh_workspace) per client.
\* disk records logical schema state. Physical WAL contents, checkpoints,
\* other processes and crashes are outside this model. "orphan" means an
\* absent main file with a WAL, SHM or journal. "badConstraints" is an old
\* schema with the expected columns but incompatible constraints.
\* "initial" creates the first schema. "multiple" and "last" represent
\* several pending upgrades and one pending upgrade, regardless of version.
RejectBeforeSync == {"orphan", "empty", "tooOld", "newer"}
InvalidSchema == {"badShape", "badConstraints", "quotedCommaChange"}
\* Only unquoted separator spacing can vary at each supported version.
\* Quoted text with a changed comma is data, not a formatting variant.
Multiple == {"multiple", "multipleSpaced"}
Last == {"last", "lastSpaced"}
Pending == Multiple \cup Last
Current == {"current", "currentSpaced"}
DiskKinds == RejectBeforeSync \cup InvalidSchema \cup Pending \cup {"absent"} \cup Current
Stages == {"initial", "multiple", "last"}
Holding == Stages \cup {"inspect", "synchronous", "check", "validated", "configure", "use"}
Final == {"ok", "error"}
Init == /\ target \in [Clients -> Roots]
        /\ phase = [c \in Clients |-> "waiting"]
        /\ owner = "none" /\ disk \in [Roots -> DiskKinds]
        /\ writes = [d \in Roots |-> {}]

SetPhase(c,p) == phase' = [phase EXCEPT ![c] = p]
Acquire(c) == /\ phase[c] = "waiting" /\ owner = "none"
              /\ owner' = c /\ SetPhase(c,"inspect") /\ UNCHANGED <<disk, writes>>
\* Read user_version before PRAGMA synchronous=FULL can load the schema.
Inspect(c,d) ==
    /\ phase[c] = "inspect"
    /\ disk[d] \notin RejectBeforeSync
    /\ disk' = IF disk[d] = "absent" THEN [disk EXCEPT ![d] = "empty"] ELSE disk
    /\ SetPhase(c,"synchronous")
    /\ UNCHANGED <<owner, writes>>
\* Only exclusive creation reaches this step with an empty file. Old
\* schemas are checked after re-reading the version under the writer lock.
Prepare(c,d) ==
    /\ phase[c] = "synchronous"
    /\ CASE disk[d] = "empty" -> SetPhase(c,"initial")
         [] disk[d] \in Multiple -> SetPhase(c,"multiple")
         [] disk[d] \in Last -> SetPhase(c,"last")
         [] disk[d] \in Current -> SetPhase(c,"configure")
         [] OTHER -> FALSE
    /\ UNCHANGED <<disk, owner, writes>>
\* Stages are private to the transaction. A failure discards them, leaving
\* the original schema (or an empty file after exclusive creation).
Advance(c) ==
    /\ CASE phase[c] = "initial" -> SetPhase(c,"multiple")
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
Proceed(c,d) == Inspect(c,d) \/ Prepare(c,d) \/ Advance(c) \/ Commit(c,d) \/ Use(c,d)
Step(c) == /\ UNCHANGED target
           /\ (Acquire(c) \/ (owner = c /\ (Proceed(c,target[c]) \/ Fail(c))))
Done == \A c \in Clients : phase[c] \in Final
Next == (\E c \in Clients : Step(c)) \/ (Done /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

GuardLifetime == {c \in Clients : phase[c] \in Holding} =
                 (IF owner = "none" THEN {} ELSE {owner})
VersionBeforeSync == \A c \in Clients :
    phase[c] = "synchronous" => disk[target[c]] # "newer"
MustReject(c) == \/ phase[c] = "inspect" /\ disk[target[c]] \in RejectBeforeSync
                 \/ phase[c] = "synchronous" /\ disk[target[c]] \in InvalidSchema
\* A second client can retry after a failed upgrade. Success still depends
\* on the environment, so check availability rather than eventual success.
CanProceed == \A c \in Clients :
    phase[c] \in Holding /\ ~MustReject(c)
    => ENABLED Proceed(c,target[c])
OnlyValidatedUse == \A c \in Clients :
    phase[c] \in {"configure", "use"} => disk[target[c]] \in Current
CommittedExactlyOnce == \A d \in Roots :
    writes[d] = {c \in Clients : target[c] = d /\ phase[c] = "ok"}
\* Start at the first missing stage and apply each remaining stage in order.
UpgradeOrder == [][\A c \in Clients :
    LET p == phase[c]
        q == phase'[c]
    IN q # "error" =>
        IF p = "synchronous" THEN <<disk[target[c]], q>> \in
            {<<"empty","initial">>,
             <<"multiple","multiple">>, <<"multipleSpaced","multiple">>,
             <<"last","last">>, <<"lastSpaced","last">>,
             <<"current","configure">>, <<"currentSpaced","configure">>}
        ELSE (p \in Stages \/ q \in Stages) => <<p, q>> \in
            {<<"initial","multiple">>, <<"multiple","last">>, <<"last","check">>}]_vars
AtomicSchemaChange == [][\A d \in Roots : disk'[d] # disk[d] =>
    \E c \in Clients : owner = c /\ target[c] = d /\
       (\/ phase[c] = "inspect" /\ disk[d] = "absent"
           /\ disk'[d] = "empty" /\ phase'[c] = "synchronous"
        \/ phase[c] = "validated" /\ disk[d] \in (Pending \cup {"empty"})
           /\ disk'[d] = "current" /\ phase'[c] = "configure")]_vars
RefuseInvalid == [][\A c \in Clients :
    MustReject(c) => phase'[c] = "error" /\ UNCHANGED disk]_vars
\* Finite non-recurring clients, assuming local operations eventually step.
AllReleased == <>(Done /\ owner = "none")
=============================================================================
