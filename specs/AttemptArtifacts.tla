---- MODULE AttemptArtifacts ----
\* A single recording attempt, one log per label. Counts abstract the
\* retained UTF-8 text bytes. Temp-file rename publishes a complete log.
EXTENDS Naturals
CONSTANT Labels, Budget, FileLimit, ToolLogLimit
Sources == {"profile", "executionLog", "workspaceTemp"}
VARIABLES phase, logs, used, toolLog, source, oversized, removed
vars == <<phase,logs,used,toolLog,source,oversized,removed>>
Init == /\ phase = "record" /\ logs = [l \in Labels |-> "absent"]
        /\ used = 0 /\ toolLog = "absent"
        /\ source \in Sources /\ oversized \in BOOLEAN /\ removed = FALSE
Log(l,n) == /\ phase = "record" /\ logs[l] = "absent" /\ used < Budget
            /\ n <= FileLimit /\ used+n <= Budget
            /\ logs' = [logs EXCEPT ![l] = "present"] /\ used' = used+n
            /\ UNCHANGED <<phase,toolLog,source,oversized,removed>>
\* Model one tool log. Only execution logs check metadata before create.
\* n is the streamed size, which may differ if the file changes after open.
\* workspaceTemp is an execution log with the expected name and canonical parent.
Copy(n) == /\ phase = "record" /\ toolLog = "absent"
           /\ (source = "profile" \/ ~oversized)
           /\ toolLog' \in (IF n > ToolLogLimit THEN {"overCap"} ELSE {"present","partial"})
           /\ removed' \in (IF source = "workspaceTemp" /\ toolLog' = "present" THEN BOOLEAN ELSE {FALSE})
           /\ UNCHANGED <<phase,logs,used,source,oversized>>
Finish(p) == /\ phase = "record" /\ phase' = p /\ UNCHANGED <<logs,used,toolLog,source,oversized,removed>>
Next == \/ \E l \in Labels, n \in 0..FileLimit : Log(l,n)
        \/ \E n \in 0..(ToolLogLimit + 1) : Copy(n)
        \/ \E p \in {"sealed","incomplete"} : Finish(p)
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
TypeOK == /\ phase \in {"record","sealed","incomplete"}
          /\ logs \in [Labels -> {"absent","present"}]
          /\ used \in 0..Budget /\ toolLog \in {"absent","present","partial","overCap"}
          /\ source \in Sources /\ oversized \in BOOLEAN /\ removed \in BOOLEAN
Preflight == oversized /\ source # "profile" => toolLog = "absent"
SafeCleanup == removed => toolLog = "present" /\ source = "workspaceTemp"
FirstLogWins == [][\A l \in Labels : logs[l] = "present" =>
                            logs'[l] = "present"]_vars
ChargeWrites == [][used' # used => (\E l \in Labels : logs[l] = "absent" /\ logs'[l] = "present")]_vars
SnapshotAfterFinish == [][phase # "record" => UNCHANGED <<logs,used,toolLog>>]_vars
ToolLogFirstCreateWins == [][toolLog # "absent" => UNCHANGED toolLog]_vars
====
