---------------------------- MODULE QueryOutput ----------------------------
\* One internal target read. Exit includes nonzero codes with partial output.
VARIABLES format, phase, file, source
vars == <<format, phase, file, source>>
UsesFile == format \in {"proto", "label_kind"}
Init == /\ format \in {"proto", "label_kind", "transitions", "files"}
        /\ phase = "new" /\ file = FALSE /\ source = "none"
Prepare == /\ phase = "new" /\ phase' = "ready" /\ file' = UsesFile
           /\ UNCHANGED <<format, source>>
Spawn == /\ phase = "ready" /\ phase' = "running"
         /\ UNCHANGED <<format, file, source>>
Exit == /\ phase = "running" /\ phase' = "exited"
        /\ UNCHANGED <<format, file, source>>
Parse == /\ source = "none"
         /\ IF file THEN /\ phase = "exited" /\ source' = "file"
                    ELSE /\ phase \in {"running", "exited"} /\ source' = "stdout"
         /\ UNCHANGED <<format, phase, file>>
\* Returning drops any owned file, including on spawn, wait or parse failure.
Return == /\ phase # "done" /\ phase' = "done" /\ file' = FALSE
          /\ UNCHANGED <<format, source>>
Next == Prepare \/ Spawn \/ Exit \/ Parse \/ Return \/ (phase = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
FileLifetime == file = (UsesFile /\ phase \in {"ready", "running", "exited"})
CorrectSource == source = "none" \/ source = IF format \in {"transitions", "files"} THEN "stdout" ELSE "file"
FileAfterExit == [][source # source' /\ source' = "file" => phase = "exited"]_vars
=============================================================================
