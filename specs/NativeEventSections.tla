---- MODULE NativeEventSections ----
\* detail::invocation_detail reads one saved file snapshot. A display cap on
\* the BEP projection does not end decoding and does not truncate log status.
VARIABLES comparison, phase, complete, seen, capped, cause, log, bep
vars == <<comparison, phase, complete, seen, capped, cause, log, bep>>
Sections == {"none","missing","pending","readError","parseError","partial","ok"}
Init == /\ comparison \in BOOLEAN
        /\ phase = "opening" /\ complete \in BOOLEAN /\ seen = FALSE
        /\ capped = FALSE /\ cause = "none" /\ log = "none" /\ bep = "none"
OpenFail(kind) == /\ phase = "opening" /\ phase' = "done" /\ cause' = kind
                  /\ log' = (IF comparison THEN "none" ELSE kind) /\ bep' = kind /\ UNCHANGED <<complete,seen,capped>>
Pending == /\ phase = "opening" /\ ~complete /\ phase' = "done" /\ cause' = "unflushed"
           /\ log' = (IF comparison THEN "none" ELSE "pending") /\ bep' = "pending" /\ UNCHANGED <<complete,seen,capped>>
Open == /\ phase = "opening" /\ phase' = "scanning"
        /\ UNCHANGED <<complete,seen,capped,cause,log,bep>>
Frame(hitCap) == /\ phase = "scanning" /\ seen' = TRUE /\ capped' = (capped \/ hitCap)
                 /\ UNCHANGED <<phase,complete,cause,log,bep>>
End(reason) ==
    LET invalid == reason # "eof"
        wholeFailure == invalid /\ ~seen
    IN /\ phase = "scanning" /\ phase' = "done" /\ cause' = reason
       /\ log' = IF comparison THEN "none" ELSE IF wholeFailure THEN reason ELSE IF invalid \/ ~complete THEN "partial" ELSE "ok"
       /\ bep' = IF wholeFailure THEN reason ELSE IF invalid \/ ~complete \/ capped THEN "partial" ELSE "ok"
       /\ UNCHANGED <<complete,seen,capped>>
Next == \/ Open \/ Pending \/ \E k \in {"missing","readError"} : OpenFail(k)
        \/ \E cap \in BOOLEAN : Frame(cap)
        \/ \E r \in {"eof","readError","parseError"} : End(r)
        \/ (phase = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next /\ UNCHANGED comparison]_vars
TypeOK == /\ phase \in {"opening","scanning","done"} /\ {seen, complete, capped} \subseteq BOOLEAN
          /\ cause \in {"none","missing","unflushed","readError","parseError","eof"}
          /\ log \in Sections /\ bep \in Sections
KeepPrefix == phase = "done" /\ seen /\ cause \in {"readError","parseError"} =>
              (comparison \/ log = "partial") /\ bep = "partial"
ExplainFirstFailure == phase = "done" /\ ~seen /\ cause \in {"readError","parseError"} =>
                       (comparison \/ log = cause) /\ bep = cause
CapIsLocal == phase = "done" /\ cause = "eof" /\ complete /\ capped =>
              (comparison \/ log = "ok") /\ bep = "partial"
PendingUnsealed == (log = "pending" \/ bep = "pending") =>
                   ~complete /\ cause = "unflushed" /\ ~seen
CompleteLog == log = "ok" => complete /\ cause = "eof"
ComparisonOmitsLog == comparison => log = "none"
====
