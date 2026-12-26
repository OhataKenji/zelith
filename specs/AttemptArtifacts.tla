---- MODULE AttemptArtifacts ----
\* A single recording attempt, one log per label. Counts abstract the
\* retained UTF-8 text bytes. Temp-file rename publishes a complete log.
EXTENDS Naturals
CONSTANT Labels, Budget, FileLimit
VARIABLES phase, logs, used, profile
vars == <<phase,logs,used,profile>>
Init == /\ phase = "record" /\ logs = [l \in Labels |-> "absent"]
        /\ used = 0 /\ profile = "absent"
Log(l,n) == /\ phase = "record" /\ logs[l] = "absent" /\ used < Budget
            /\ n <= FileLimit /\ used+n <= Budget
            /\ logs' = [logs EXCEPT ![l] = "present"] /\ used' = used+n
            /\ UNCHANGED <<phase,profile>>
\* The profile models either tool log. Each local URI can create the fixed
\* destination once. Remote and inline entries stutter, as do open failures.
Copy(p) == /\ phase = "record" /\ profile = "absent"
           /\ profile' = p /\ UNCHANGED <<phase,logs,used>>
Finish(p) == /\ phase = "record" /\ phase' = p /\ UNCHANGED <<logs,used,profile>>
Next == \/ \E l \in Labels, n \in 0..FileLimit : Log(l,n)
        \/ \E p \in {"present","partial","overCap"} : Copy(p)
        \/ \E p \in {"sealed","incomplete"} : Finish(p)
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
TypeOK == /\ phase \in {"record","sealed","incomplete"}
          /\ logs \in [Labels -> {"absent","present"}]
          /\ used \in 0..Budget /\ profile \in {"absent","present","partial","overCap"}
FirstLogWins == [][\A l \in Labels : logs[l] = "present" =>
                            logs'[l] = "present"]_vars
ChargeWrites == [][used' # used => (\E l \in Labels : logs[l] = "absent" /\ logs'[l] = "present")]_vars
SnapshotAfterFinish == [][phase # "record" => UNCHANGED <<logs,used,profile>>]_vars
ProfileFirstCreateWins == [][profile # "absent" => UNCHANGED profile]_vars
====
