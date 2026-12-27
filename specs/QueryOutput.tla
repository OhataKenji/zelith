---------------------------- MODULE QueryOutput ----------------------------
\* Each target read owns one temporary file. A nonzero Bazel exit may
\* leave a partial result that the parser can still read.
VARIABLES phase, file, parsed
vars == <<phase, file, parsed>>
Init == phase = "new" /\ file = FALSE /\ parsed = FALSE
Prepare == /\ phase = "new" /\ phase' = "ready" /\ file' = TRUE
           /\ UNCHANGED parsed
Spawn == /\ phase = "ready" /\ phase' = "running"
         /\ UNCHANGED <<file, parsed>>
Exit == /\ phase = "running" /\ phase' = "exited"
        /\ UNCHANGED <<file, parsed>>
Parse == /\ phase = "exited" /\ ~parsed /\ parsed' = TRUE
         /\ UNCHANGED <<phase, file>>
\* Returning drops the file even on spawn, wait or parse failure.
Return == /\ phase # "done" /\ phase' = "done" /\ file' = FALSE
          /\ UNCHANGED parsed
Next == Prepare \/ Spawn \/ Exit \/ Parse \/ Return \/ (phase = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
FileLifetime == file = (phase \in {"ready", "running", "exited"})
FileAfterExit == [][~parsed /\ parsed' => file /\ phase = "exited"]_vars
=============================================================================
