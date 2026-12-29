---------------------------- MODULE QueryOutput ----------------------------
\* ingest.rs: fetch owns a temporary file, drains stderr after exit, and
\* hands the parsed value to classify_output. "other" includes termination
\* without an exit code. For inspector tabs, no result qualifies as "data"
\* under the caller's partial-result policy.
VARIABLES phase, file, exit, parse, outcome
vars == <<phase, file, exit, parse, outcome>>
Init == /\ phase = "new" /\ file = FALSE
        /\ exit = "none" /\ parse = "unread" /\ outcome = "pending"
Prepare == /\ phase = "new" /\ phase' = "ready" /\ file' = TRUE
           /\ UNCHANGED <<exit, parse, outcome>>
Spawn == /\ phase = "ready" /\ phase' = "running"
         /\ UNCHANGED <<file, exit, parse, outcome>>
Exit == /\ phase = "running" /\ phase' = "exited"
        /\ exit' \in {"zero", "other"}
        /\ UNCHANGED <<file, parse, outcome>>
Drain == /\ phase = "exited" /\ phase' = "drained"
         /\ UNCHANGED <<file, exit, parse, outcome>>
\* The parser consumes the file. The value classification has no file handle.
Consume == /\ phase = "drained" /\ phase' = "consumed" /\ file' = FALSE
           /\ parse' \in {"invalid", "empty", "data"}
           /\ UNCHANGED <<exit, outcome>>
Classify == /\ phase = "consumed" /\ phase' = "done"
            /\ outcome' = IF parse = "invalid" THEN "failed"
                           ELSE IF exit = "zero" THEN "ok"
                           ELSE IF parse = "data" THEN "partial"
                           ELSE "failed"
            /\ UNCHANGED <<file, exit, parse>>
Abort == /\ phase \notin {"consumed", "done"} /\ phase' = "done" /\ file' = FALSE
         /\ outcome' = "failed" /\ UNCHANGED <<exit, parse>>
Next == Prepare \/ Spawn \/ Exit \/ Drain \/ Consume \/ Classify \/ Abort
        \/ (phase = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
FileLifetime == file = (phase \in {"ready", "running", "exited", "drained"})
FileAfterExit == [][parse = "unread" /\ parse' # "unread" =>
                    file /\ phase = "drained" /\ phase' = "consumed"]_vars
ValidOutputOnly == outcome \in {"ok", "partial"} => parse \in {"empty", "data"}
PartialRequiresData == outcome = "partial" => exit = "other" /\ parse = "data"
PartialDataIsPublished == phase = "done" /\ exit = "other" /\ parse = "data" => outcome = "partial"
ZeroKeepsEmpty == phase = "done" /\ exit = "zero" /\ parse = "empty" => outcome = "ok"
NonzeroEmptyFails == phase = "done" /\ exit = "other" /\ parse = "empty" => outcome = "failed"
=============================================================================
