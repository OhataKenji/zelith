--------------------------- MODULE BoundedProcess ---------------------------
EXTENDS Naturals
CONSTANT Deadline
VARIABLES now, cancel, wait, pipes, result, signalled, drain
vars == <<now, cancel, wait, pipes, result, signalled, drain>>
Streams == {"stdout","stderr"}
PipeStates(s) == [p \in Streams |-> s]
TerminalWait == {"exited","unknown","cancelled","timeout"}

\* src-tauri/src/bazel_output.rs: run_bazel_bounded samples the flag before
\* spawn (not atomically with it); the deadline is supplied by the caller.
\* Both module and workspace info reads observe the shared shutdown flag.
\* ShutdownJoin checks admission and the lifetime of the guard. This model
\* starts at the second check, after admission but before spawn.
\* Deadline is one absolute logical instant shared by wait and both readers.
\* Byte caps, OS scheduling and the duration/success of kill/wait syscalls
\* are outside this finite control model. "ok" returns a status, not exit 0.
\* bazel.wait covers only the process wait; once it ends, the readers
\* finishing is the separate drain phase before the result is produced.
Init == /\ now \in 0..Deadline /\ cancel \in BOOLEAN
        /\ wait = "precheck" /\ pipes = PipeStates("none")
        /\ result = "pending" /\ signalled = "none" /\ drain = FALSE
Tick == /\ now < Deadline /\ now' = now + 1
        /\ UNCHANGED <<cancel, wait, pipes, result, signalled, drain>>
Cancel == /\ ~cancel /\ cancel' = TRUE /\ UNCHANGED <<now, wait, pipes, result, signalled, drain>>
Check == /\ wait = "precheck"
         /\ wait' = IF cancel THEN "notSpawned" ELSE "spawn"
         /\ result' = IF cancel THEN "cancelled" ELSE result
         /\ UNCHANGED <<now, cancel, pipes, signalled, drain>>
Spawn == /\ wait = "spawn"
         /\ (\/ wait' = "running" /\ pipes' = PipeStates("reading") /\ UNCHANGED result
             \/ wait' = "notSpawned" /\ result' = "spawnError" /\ UNCHANGED pipes)
         /\ UNCHANGED <<now, cancel, signalled, drain>>

\* Independent readers: returning a status does not imply EOF (a descendant
\* may retain a writer); conversely both streams may close before child exit.
Read(p) == /\ pipes[p] = "reading"
           /\ \E s \in (IF now = Deadline THEN {"timeout"} ELSE {"eof","error"}) :
                  pipes' = [pipes EXCEPT ![p] = s]
           /\ UNCHANGED <<now, cancel, wait, result, signalled, drain>>
\* try_wait's Some(status) and error precede the flag/deadline checks. Only
\* Ok(None) justifies the signal-and-reap attempt; cancel wins over timeout.
Poll == /\ wait = "running"
        /\ (\/ wait' \in {"exited","unknown"} /\ UNCHANGED signalled
            \/ (cancel \/ now = Deadline) /\ signalled' = "kill"
               /\ wait' = IF cancel THEN "cancelled" ELSE "timeout")
        /\ UNCHANGED <<now, cancel, pipes, result, drain>>
\* The wait span ends at reap; the post-exit pipe drain is a separate phase
\* that begins once the wait is terminal — even when both readers already
\* finished — and ends before the result is produced.
Drain == /\ wait \in TerminalWait
         /\ ~drain
         /\ drain' = TRUE
         /\ UNCHANGED <<now, cancel, wait, pipes, result, signalled>>
Join == /\ wait \in TerminalWait
        /\ drain
        /\ \A p \in Streams : pipes[p] # "reading"
        /\ result' = CASE wait # "exited" -> wait
                        [] pipes["stdout"] # "eof" -> pipes["stdout"]
                        [] pipes["stderr"] # "eof" -> pipes["stderr"]
                        [] OTHER -> "ok"
        /\ UNCHANGED <<now, cancel, wait, pipes, signalled, drain>>
Next == IF result = "pending"
        THEN Tick \/ Cancel \/ Check \/ Spawn \/ Poll \/ Drain \/ Join
             \/ (\E p \in Streams : Read(p))
        ELSE UNCHANGED vars
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

PrecancelRefused == [][wait = "precheck" /\ cancel => wait' # "spawn"]_vars
SignalOnlyUnreaped == [][signalled = "none" /\ signalled' # "none" =>
    wait = "running" /\ (cancel \/ now = Deadline)]_vars
KillOnEarlyExit == wait \in {"cancelled", "timeout"} => signalled = "kill"
NoReaderLeak == result # "pending" => \A p \in Streams : pipes[p] # "reading"
CompleteOutput == result = "ok" => wait = "exited" /\ pipes = PipeStates("eof")
SharedTimeout == (wait = "timeout" \/ (\E p \in Streams : pipes[p] = "timeout")) => now = Deadline
DrainAfterWait == drain => wait \in TerminalWait
\* Weak progress assumes workers, time, and OS calls are not stuck. No EOF
\* fairness: a writer can stay open through the entire deadline.
Settles == <>(result # "pending")
=============================================================================
