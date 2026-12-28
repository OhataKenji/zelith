---------------------------- MODULE QueryOutput ----------------------------
\* Each target read owns one temporary file. A nonzero Bazel exit may
\* leave a partial result that the parser can still read. Once Bazel has
\* exited, the file is streamed through the parser as one step.
VARIABLES phase, file, parsed
vars == <<phase, file, parsed>>
Init == phase = "new" /\ file = FALSE /\ parsed = FALSE
Prepare == /\ phase = "new" /\ phase' = "ready" /\ file' = TRUE
           /\ UNCHANGED parsed
Spawn == /\ phase = "ready" /\ phase' = "running"
         /\ UNCHANGED <<file, parsed>>
Exit == /\ phase = "running" /\ phase' = "exited"
        /\ UNCHANGED <<file, parsed>>
\* The wait is over; reading the file and parsing its contents is one phase.
Consume == /\ phase = "exited" /\ ~parsed
           /\ phase' = "consumed" /\ parsed' = TRUE
           /\ UNCHANGED file
\* Returning drops the file even on spawn, wait or read/parse failure.
Return == /\ phase # "done" /\ phase' = "done" /\ file' = FALSE
          /\ UNCHANGED parsed
Next == Prepare \/ Spawn \/ Exit \/ Consume \/ Return \/ (phase = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
FileLifetime == file = (phase \in {"ready", "running", "exited", "consumed"})
FileAfterExit == [][~parsed /\ parsed' => file /\ phase = "exited" /\ phase' = "consumed"]_vars
=============================================================================
