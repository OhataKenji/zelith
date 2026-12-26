-------------------------- MODULE ReceiptRecovery --------------------------
EXTENDS Naturals
\* One invocation across process restarts. SQLite transactions are atomic;
\* flushed files survive a process exit (not a disk failure or power loss).
CONSTANT MaxAttempts
VARIABLES phase, attempt, files, copies, complete, committed, acked
vars == <<phase, attempt, files, copies, complete, committed, acked>>
Init == /\ phase = "offline" /\ attempt = 0 /\ files = {} /\ copies = {}
        /\ complete = FALSE /\ committed = {} /\ acked = {}
Boot == /\ phase = "offline" /\ phase' = "idle"
        /\ UNCHANGED <<attempt, files, copies, complete, committed, acked>>
Reserve == /\ phase = "idle" /\ ~complete /\ attempt < MaxAttempts
           /\ attempt' = attempt + 1 /\ phase' = "recording"
           /\ UNCHANGED <<files, copies, complete, committed, acked>>
\* Optional validated copy before SQL. A crash can leave it on disk.
Flush == /\ phase = "recording" /\ phase' = "flushed"
         /\ copies' \in {copies, copies \cup {attempt}}
         /\ files' = files \cup {attempt} /\ UNCHANGED <<attempt, complete, committed, acked>>
\* Normal EOF may commit and ACK even without last_message. Only a sealed
\* receipt prevents a retry from reserving another attempt.
Commit == /\ phase = "flushed" /\ phase' = "saved" /\ complete' \in BOOLEAN
          /\ (attempt \in copies => complete')
          /\ committed' = committed \cup {attempt} /\ UNCHANGED <<attempt, files, copies, acked>>
Replay == /\ phase = "idle" /\ complete /\ phase' = "replay"
          /\ UNCHANGED <<attempt, files, copies, complete, committed, acked>>
Ack == /\ phase \in {"saved","replay"} /\ phase' = "idle" /\ acked' = acked \cup {attempt}
       /\ UNCHANGED <<attempt, files, copies, complete, committed>>
Crash == /\ phase # "offline" /\ phase' = "offline"
         /\ UNCHANGED <<attempt, files, copies, complete, committed, acked>>
Next == Boot \/ Reserve \/ Flush \/ Commit \/ Replay \/ Ack \/ Crash
Spec == Init /\ [][Next]_vars
ReadableCopies == IF complete THEN copies \cap {attempt} ELSE {}
NoStaleCopy == /\ copies \subseteq files
               /\ ReadableCopies \subseteq committed
               /\ (phase = "recording" => attempt \notin copies)
VisibleComplete == complete => attempt \in committed /\ attempt \in files
AckImpliesCommit == acked \subseteq committed /\ committed \subseteq files
ReplayReadOnly == [][complete => UNCHANGED <<complete, attempt, committed, files, copies>>]_vars
\* A pre-commit crash can leave an orphan file but cannot select it as a
\* completed result. Reservation on the next connection chooses a fresh id.
NoOrphanPromotion == [][~complete /\ complete' =>
                       phase = "flushed" /\ attempt' = attempt]_vars
=============================================================================
