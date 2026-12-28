---- MODULE NativeEventSections ----
\* One saved snapshot supplies three views. The two display budgets are independent.
VARIABLES phase, complete, seen, capped, cause, log, bep, artifacts
views == <<log, bep, artifacts>>
vars == <<phase, complete, seen, capped, cause, views>>
Sections == {"none","missing","pending","readError","parseError","partial","ok"}
Limits == {"bep", "artifacts"}
Init == /\ phase = "opening" /\ complete \in BOOLEAN /\ seen = FALSE
        /\ capped = {} /\ cause = "none" /\ log = "none" /\ bep = "none" /\ artifacts = "none"
SetAll(s) == /\ log' = s /\ bep' = s /\ artifacts' = s
OpenFail(kind) == /\ phase = "opening" /\ phase' = "done" /\ cause' = kind
                  /\ SetAll(kind) /\ UNCHANGED <<complete,seen,capped>>
Pending == /\ phase = "opening" /\ ~complete /\ phase' = "done" /\ cause' = "unflushed"
           /\ SetAll("pending") /\ UNCHANGED <<complete,seen,capped>>
Open == /\ phase = "opening" /\ phase' = "scanning"
        /\ UNCHANGED <<complete,seen,capped,cause,views>>
Frame(hitCaps) == /\ phase = "scanning" /\ seen' = TRUE /\ capped' = capped \cup hitCaps
                  /\ UNCHANGED <<phase,complete,cause,views>>
End(reason) ==
    LET invalid == reason # "eof"
        result(view) == IF invalid /\ ~seen THEN reason
                        ELSE IF invalid \/ ~complete \/ view \in capped THEN "partial" ELSE "ok"
    IN /\ phase = "scanning" /\ phase' = "done" /\ cause' = reason
       /\ log' = result("log") /\ bep' = result("bep") /\ artifacts' = result("artifacts")
       /\ UNCHANGED <<complete,seen,capped>>
Next == \/ Open \/ Pending \/ \E k \in {"missing","readError"} : OpenFail(k)
        \/ \E caps \in SUBSET Limits : Frame(caps)
        \/ \E r \in {"eof","readError","parseError"} : End(r)
        \/ (phase = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK == /\ phase \in {"opening","scanning","done"} /\ {seen, complete} \subseteq BOOLEAN
          /\ capped \subseteq Limits
          /\ cause \in {"none","missing","unflushed","readError","parseError","eof"}
          /\ {log, bep, artifacts} \subseteq Sections
KeepPrefix == phase = "done" /\ seen /\ cause \in {"readError","parseError"} =>
              views = <<"partial", "partial", "partial">>
ExplainFirstFailure == phase = "done" /\ ~seen /\ cause \in {"readError","parseError"} =>
                       views = <<cause, cause, cause>>
CapIsLocal == phase = "done" /\ cause = "eof" /\ complete =>
              /\ log = "ok"
              /\ bep = (IF "bep" \in capped THEN "partial" ELSE "ok")
              /\ artifacts = (IF "artifacts" \in capped THEN "partial" ELSE "ok")
PendingUnsealed == "pending" \in {log, bep, artifacts} =>
                   ~complete /\ cause = "unflushed" /\ ~seen
CompleteLog == log = "ok" => complete /\ cause = "eof"
\* Both reads scan the same sections. Only the IPC response differs.
Detail == [record |-> "saved", log |-> log, bep |-> bep, artifacts |-> artifacts]
Comparison == [record |-> Detail.record, bep |-> Detail.bep]
ComparisonIsCompact == phase = "done" =>
    Comparison = [k \in (DOMAIN Detail \ {"log", "artifacts"}) |-> Detail[k]]
====
