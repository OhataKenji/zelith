-------------------------- MODULE ReceiptRecovery --------------------------
EXTENDS Naturals
\* One invocation across process restarts. SQLite transactions are atomic;
\* flushed files survive a process exit (not a disk failure or power loss).
CONSTANT MaxAttempts
VARIABLES phase, root, attempt, files, complete, committed, acked
vars == <<phase, root, attempt, files, complete, committed, acked>>
Init == /\ phase = "offline" /\ root = "none" /\ attempt = 0 /\ files = {}
        /\ complete = FALSE /\ committed = {} /\ acked = {}
Boot == /\ phase = "offline" /\ phase' = "idle" /\ UNCHANGED root
        /\ UNCHANGED <<attempt, files, complete, committed, acked>>
\* Every receipt, including a replay, must sync the root and parent.
\* A failed sync can leave a directory on disk without a usable handle.
Open == /\ phase = "idle" /\ phase' = "opened" /\ root' \in {"synced","failed"}
        /\ UNCHANGED <<attempt, files, complete, committed, acked>>
Replace == /\ phase \in {"recording","flushed","replay"} /\ root = "synced"
           /\ root' = "replaced" /\ UNCHANGED <<phase, attempt, files, complete, committed, acked>>
Reject == /\ root \in {"failed","replaced"} /\ phase' = "idle" /\ root' = "none"
          /\ UNCHANGED <<attempt, files, complete, committed, acked>>
Reserve == /\ phase = "opened" /\ root = "synced" /\ ~complete /\ attempt < MaxAttempts
           /\ attempt' = attempt + 1 /\ phase' = "recording"
           /\ UNCHANGED <<files, complete, committed, acked>>
Flush == /\ phase = "recording" /\ phase' = "flushed"
         /\ files' = files \cup {attempt} /\ UNCHANGED <<attempt, complete, committed, acked>>
\* Normal EOF may commit and ACK even without last_message. Only a sealed
\* receipt prevents a retry from reserving another attempt.
Commit == /\ phase = "flushed" /\ root = "synced" /\ phase' = "saved" /\ complete' \in BOOLEAN
          /\ committed' = committed \cup {attempt} /\ UNCHANGED <<attempt, files, acked>>
Replay == /\ phase = "opened" /\ root = "synced" /\ complete /\ phase' = "replay"
          /\ UNCHANGED <<attempt, files, complete, committed, acked>>
Ack == /\ root = "synced" /\ root' = "none"
       /\ phase \in {"saved","replay"} /\ phase' = "idle" /\ acked' = acked \cup {attempt}
       /\ UNCHANGED <<attempt, files, complete, committed>>
Crash == /\ root' = "none" /\ phase # "offline" /\ phase' = "offline"
         /\ UNCHANGED <<attempt, files, complete, committed, acked>>
Next == Open \/ Replace \/ Reject \/ Boot \/ Crash \/ Ack
        \/ ((Reserve \/ Flush \/ Commit \/ Replay) /\ UNCHANGED root)
Spec == Init /\ [][Next]_vars

FreshReceipt == phase \in {"idle","offline"} => root = "none"
SameRoot == [][(attempt' # attempt \/ committed' # committed \/ acked' # acked
               \/ (phase # "replay" /\ phase' = "replay")) => root = "synced"]_vars
RetryAvailable == /\ phase = "idle" => ENABLED Open
                  /\ root \in {"failed","replaced"} => ENABLED Reject
                  /\ phase = "opened" /\ root = "synced" /\ (complete \/ attempt < MaxAttempts)
                     => ENABLED (Reserve \/ Replay)
VisibleComplete == complete => attempt \in committed /\ attempt \in files
AckImpliesCommit == acked \subseteq committed /\ committed \subseteq files
ReplayReadOnly == [][complete => UNCHANGED <<complete, attempt, committed, files>>]_vars
\* A pre-commit crash can leave an orphan file but cannot select it as a
\* completed result. Reservation on the next connection chooses a fresh id.
NoOrphanPromotion == [][~complete /\ complete' =>
                       phase = "flushed" /\ attempt' = attempt]_vars
=============================================================================
