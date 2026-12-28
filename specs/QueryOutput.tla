---------------------------- MODULE QueryOutput ----------------------------
\* Each target read owns one temporary file. A nonzero Bazel exit may
\* leave a partial result that the parser can still read. Once Bazel has
\* exited, stderr is drained before the file is streamed through the
\* parser as one step.
VARIABLES phase, file, parsed
vars == <<phase, file, parsed>>
Init == phase = "new" /\ file = FALSE /\ parsed = FALSE
Prepare == /\ phase = "new" /\ phase' = "ready" /\ file' = TRUE
           /\ UNCHANGED parsed
Spawn == /\ phase = "ready" /\ phase' = "running"
         /\ UNCHANGED <<file, parsed>>
Exit == /\ phase = "running" /\ phase' = "exited"
        /\ UNCHANGED <<file, parsed>>
\* The wait is over; draining stderr is its own step before parsing.
Drain == /\ phase = "exited" /\ phase' = "drained"
         /\ UNCHANGED <<file, parsed>>
\* Reading the file and parsing its contents is one phase.
Consume == /\ phase = "drained" /\ ~parsed
           /\ phase' = "consumed" /\ parsed' = TRUE
           /\ UNCHANGED file
\* Returning drops the file even on spawn, wait, drain or read/parse failure.
Return == /\ phase # "done" /\ phase' = "done" /\ file' = FALSE
          /\ UNCHANGED parsed
Next == Prepare \/ Spawn \/ Exit \/ Drain \/ Consume \/ Return \/ (phase = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
FileLifetime == file = (phase \in {"ready", "running", "exited", "drained", "consumed"})
FileAfterExit == [][~parsed /\ parsed' => file /\ phase = "drained" /\ phase' = "consumed"]_vars
=============================================================================
