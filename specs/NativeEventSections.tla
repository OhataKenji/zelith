---- MODULE NativeEventSections ----
\* detail::invocation_detail reads one saved file snapshot. A display cap on
\* the BEP projection does not end decoding and does not truncate log status.
VARIABLES phase, complete, seen, capped, cause, log, bep
vars == <<phase, complete, seen, capped, cause, log, bep>>
Sections == {"none","missing","pending","readError","parseError","partial","ok"}
Init == /\ phase = "opening" /\ complete \in BOOLEAN /\ seen = FALSE
        /\ capped = FALSE /\ cause = "none" /\ log = "none" /\ bep = "none"
OpenFail(kind) == /\ phase = "opening" /\ phase' = "done" /\ cause' = kind
                  /\ log' = kind /\ bep' = kind /\ UNCHANGED <<complete,seen,capped>>
Pending == /\ phase = "opening" /\ ~complete /\ phase' = "done" /\ cause' = "unflushed"
           /\ log' = "pending" /\ bep' = "pending" /\ UNCHANGED <<complete,seen,capped>>
Open == /\ phase = "opening" /\ phase' = "scanning"
        /\ UNCHANGED <<complete,seen,capped,cause,log,bep>>
Frame(hitCap) == /\ phase = "scanning" /\ seen' = TRUE /\ capped' = (capped \/ hitCap)
                 /\ UNCHANGED <<phase,complete,cause,log,bep>>
End(reason) ==
    LET invalid == reason # "eof"
        wholeFailure == invalid /\ ~seen
    IN /\ phase = "scanning" /\ phase' = "done" /\ cause' = reason
       /\ log' = IF wholeFailure THEN reason ELSE IF invalid \/ ~complete THEN "partial" ELSE "ok"
       /\ bep' = IF wholeFailure THEN reason ELSE IF invalid \/ ~complete \/ capped THEN "partial" ELSE "ok"
       /\ UNCHANGED <<complete,seen,capped>>
Next == \/ Open \/ Pending \/ \E k \in {"missing","readError"} : OpenFail(k)
        \/ \E cap \in BOOLEAN : Frame(cap)
        \/ \E r \in {"eof","readError","parseError"} : End(r)
        \/ (phase = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK == /\ phase \in {"opening","scanning","done"} /\ {seen, complete, capped} \subseteq BOOLEAN
          /\ cause \in {"none","missing","unflushed","readError","parseError","eof"}
          /\ log \in Sections /\ bep \in Sections
KeepPrefix == phase = "done" /\ seen /\ cause \in {"readError","parseError"} =>
              log = "partial" /\ bep = "partial"
ExplainFirstFailure == phase = "done" /\ ~seen /\ cause \in {"readError","parseError"} =>
                       log = cause /\ bep = cause
CapIsLocal == phase = "done" /\ cause = "eof" /\ complete /\ capped =>
              log = "ok" /\ bep = "partial"
PendingUnsealed == (log = "pending" \/ bep = "pending") =>
                   ~complete /\ cause = "unflushed" /\ ~seen
CompleteLog == log = "ok" => complete /\ cause = "eof"
\* Both reads scan the same sections. Only the IPC response differs.
Detail == [record |-> "saved", log |-> log, bep |-> bep]
Comparison == [record |-> Detail.record, bep |-> Detail.bep]
ComparisonOmitsLog == phase = "done" =>
    Comparison = [k \in (DOMAIN Detail \ {"log"}) |-> Detail[k]]
====
