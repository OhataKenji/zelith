--------------------------- MODULE TargetLoader ----------------------------
\* One workspace object, downstream of TargetSnapshot. "target" means a
\* selected label present in its index; package/no selection is FALSE.
\* A tab or flag change retains static detail and retires the phase wrapper.
\* A target change replaces both. There may be one retired in-flight read,
\* which must drain before the replacement can take the path's read slot.
VARIABLES target, page, tab, detail, phase, job, current
vars == <<target,page,tab,detail,phase,job,current>>
Tabs == {"definition","actions","configured"}
\* A successful detail reply carries the values and any docs together.
Ready == {"plain","documented"}
Init == /\ target = FALSE /\ page = TRUE /\ tab = "definition"
        /\ detail = "empty" /\ phase = "empty" /\ job = "idle" /\ current = FALSE
Needed(t,p,b,d,f) == CASE ~t -> "idle"
                       [] d = "empty" -> "detail"
                       [] d \in Ready /\ p /\ b # "definition" /\ f = "empty" -> "phase"
                       [] OTHER -> "idle"
\* Scheduling and the old job's finally block are atomic at the IPC boundary.
Schedule(t,p,b,d,f,retire) ==
    IF job = "idle"
    THEN /\ job' = Needed(t,p,b,d,f) /\ current' = (job' # "idle")
    ELSE /\ job' = job /\ current' = (current /\ ~retire)
Select(t) == /\ target' = t /\ detail' = "empty" /\ phase' = "empty"
             /\ Schedule(t,page,tab,"empty","empty",TRUE) /\ UNCHANGED <<page,tab>>
Configure(b) == /\ tab' = b /\ phase' = "empty"
                /\ Schedule(target,page,b,detail,"empty",TRUE) /\ UNCHANGED <<target,page,detail>>
Navigate == /\ page' = ~page /\ Schedule(target,page',tab,detail,phase,FALSE)
            /\ UNCHANGED <<target,tab,detail,phase>>
Finish(v) ==
    /\ job # "idle"
    /\ detail' = IF current /\ job = "detail" THEN v ELSE detail
    /\ phase' = IF current /\ job = "phase" /\ page THEN v ELSE phase
    /\ job' = Needed(target,page,tab,detail',phase') /\ current' = (job' # "idle")
    /\ UNCHANGED <<target,page,tab>>
Next == Navigate \/ (\E t \in BOOLEAN : Select(t)) \/ (\E b \in Tabs : Configure(b)) \/
        (\E v \in (IF job = "detail" THEN Ready ELSE {"ready"}) \cup {"failed"} : Finish(v))
Spec == Init /\ [][Next]_vars
NoBusyLeak == job = "idle" => Needed(target,page,tab,detail,phase) = "idle"
PhaseAfterDetail == current /\ job = "phase" => target /\ tab # "definition" /\ detail \in Ready
NoDetailReload == detail \in Ready => ~(current /\ job = "detail")
NoRetiredPublication == [][(~current \/ job = "idle") =>
                            (detail' \in Ready => detail' = detail) /\
                            (phase' = "ready" => phase = "ready")]_vars
=============================================================================
