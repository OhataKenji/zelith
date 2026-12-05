---------------------------- MODULE ProducerHandoff ----------------------------
\* One artifact-input click either reveals a producer already present in the
\* action list locally, or hands a missing producer to the workspace-keyed
\* query editor. Target flags are applied separately from editor flag edits;
\* navigation can leave Query and return to Targets without losing either one.
Pages == {"targets","query"}
Editors == {"clean","dirty","trace"}
Flags == {"blank","A","B"}
Results == {"none","current"}
Events == {"none","local","missing","navigate","apply","edit","flags","execute","reply"}
VARIABLES page, editor, flags, applied, flight, eligible, stale, result, last
vars == <<page,editor,flags,applied,flight,eligible,stale,result,last>>
Init == /\ page = "targets" /\ editor = "clean" /\ flags = "blank"
        /\ applied = "blank"
        /\ flight = FALSE /\ eligible = FALSE /\ stale = FALSE
        /\ result = "none" /\ last = "none"
LocalTrace == /\ last' = "local"
              /\ UNCHANGED <<page,editor,flags,applied,flight,eligible,stale,result>>
MissingTrace == /\ page' = "query" /\ editor' = "trace"
                /\ flags' = IF page = "targets" THEN applied ELSE flags
                /\ eligible' = FALSE /\ stale' = FALSE /\ result' = "none"
                /\ last' = "missing" /\ UNCHANGED <<applied,flight>>
Navigate == /\ page' \in Pages \ {page} /\ last' = "navigate"
            /\ UNCHANGED <<editor,flags,applied,flight,eligible,stale,result>>
ApplyTargetFlags == /\ page = "targets" /\ applied' \in Flags /\ last' = "apply"
                    /\ UNCHANGED <<page,editor,flags,flight,eligible,stale,result>>
EditCode == /\ page = "query" /\ editor' = "dirty" /\ eligible' = FALSE
            /\ stale' = FALSE /\ result' = "none" /\ last' = "edit"
            /\ UNCHANGED <<page,flags,applied,flight>>
EditFlags == /\ page = "query" /\ flags' \in Flags /\ eligible' = FALSE
             /\ stale' = FALSE /\ result' = "none" /\ last' = "flags"
             /\ UNCHANGED <<page,editor,applied,flight>>
Execute == /\ page = "query" /\ ~flight
           /\ flight' = TRUE /\ eligible' = TRUE /\ stale' = FALSE
           /\ result' = "none" /\ last' = "execute"
           /\ UNCHANGED <<page,editor,flags,applied>>
Reply == /\ flight
         /\ flight' = FALSE
         /\ result' = IF eligible THEN "current" ELSE "none"
         /\ stale' = IF eligible THEN FALSE ELSE TRUE
         /\ eligible' = FALSE /\ last' = "reply"
         /\ UNCHANGED <<page,editor,flags,applied>>
Next == LocalTrace \/ MissingTrace \/ Navigate \/ ApplyTargetFlags
       \/ EditCode \/ EditFlags \/ Execute \/ Reply
Spec == Init /\ [][Next]_vars
StaleNeverVisible == stale => result = "none"
MissingHandoff == [][last' = "missing" =>
                       page' = "query" /\ editor' = "trace"
                       /\ flags' = (IF page = "targets" THEN applied ELSE flags)
                       /\ result' = "none" /\ eligible' = FALSE /\ flight' = flight]_vars
DirtyWorkReplaced == [][editor = "dirty" /\ last' = "missing" => editor' = "trace"]_vars
HandoffRetiresResult == [][last' = "missing" =>
                             result' = "none" /\ stale' = FALSE /\ eligible' = FALSE]_vars
LocalStaysInPlace == [][last' = "local" =>
                          page' = page /\ editor' = editor /\ flags' = flags
                          /\ applied' = applied /\ result' = result /\ flight' = flight]_vars
RunOnlyExplicit == [][flight' /\ ~flight => last' = "execute"]_vars
=============================================================================
