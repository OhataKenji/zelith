---------------------------- MODULE QueryOutput ----------------------------
\* One internal target read. Exit includes nonzero codes with partial output.
VARIABLES proto, phase, file, source
vars == <<proto, phase, file, source>>
Init == /\ proto \in BOOLEAN /\ phase = "new" /\ file = FALSE /\ source = "none"
Prepare == /\ phase = "new" /\ phase' = "ready" /\ file' = proto
           /\ UNCHANGED <<proto, source>>
Spawn == /\ phase = "ready" /\ phase' = "running"
         /\ UNCHANGED <<proto, file, source>>
Exit == /\ phase = "running" /\ phase' = "exited"
        /\ UNCHANGED <<proto, file, source>>
Parse == /\ source = "none"
         /\ IF file THEN /\ phase = "exited" /\ source' = "file"
                    ELSE /\ phase \in {"running", "exited"} /\ source' = "stdout"
         /\ UNCHANGED <<proto, phase, file>>
\* Returning drops any owned file, including on spawn, wait or parse failure.
Return == /\ phase # "done" /\ phase' = "done" /\ file' = FALSE
          /\ UNCHANGED <<proto, source>>
Next == Prepare \/ Spawn \/ Exit \/ Parse \/ Return \/ (phase = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
FileLifetime == file = (proto /\ phase \in {"ready", "running", "exited"})
CorrectSource == source = "none" \/ source = IF proto THEN "file" ELSE "stdout"
FileAfterExit == [][source # source' /\ source' = "file" => phase = "exited"]_vars
=============================================================================
