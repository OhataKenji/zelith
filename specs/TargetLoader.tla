--------------------------- MODULE TargetLoader ----------------------------
\* One workspace object, downstream of TargetSnapshot. A selection owns
\* detail and BUILD. Tab or flag changes retire only a phase read.
\* One retired job may still occupy the shared slot (ws.targetBusy).
VARIABLES target, page, tab, detail, phase, build, showBuild, job, current, docOpen
loader == <<target,page,tab,detail,phase,build,showBuild,job,current>>
vars == <<loader, docOpen>>
Tabs == {"definition","actions","configured"}
Ready == {"plain","documented"}
Init == /\ docOpen = FALSE
        /\ target = FALSE /\ page = TRUE /\ tab = "definition"
        /\ detail = "empty" /\ phase = "empty" /\ job = "idle" /\ current = FALSE
        /\ build = "empty" /\ showBuild = FALSE

InspectorJob ==
    IF tab = "definition"
    THEN IF showBuild /\ build = "empty" THEN "build" ELSE "idle"
    ELSE IF phase = "empty" THEN "phase" ELSE "idle"

Needed == CASE ~target -> "idle"
            [] detail = "empty" -> "detail"
            [] detail \in Ready /\ page -> InspectorJob
            [] OTHER -> "idle"
Schedule(retire) ==
    IF job = "idle"
    THEN /\ job' = Needed' /\ current' = (job' # "idle")
    ELSE /\ job' = job /\ current' = (current /\ ~retire)

\* Back/forward may restore BUILD for the new selection.
Select(t) == /\ target' = t /\ detail' = "empty" /\ phase' = "empty"
             /\ build' = "empty" /\ showBuild' \in (IF t THEN BOOLEAN ELSE {FALSE})
             /\ UNCHANGED <<page,tab>> /\ Schedule(TRUE)
Configure(b) == /\ tab' = b /\ phase' = "empty"
                /\ UNCHANGED <<target,page,detail,build,showBuild>> /\ Schedule(job = "phase")
Toggle == /\ target /\ page /\ detail \in Ready /\ tab = "definition"
          /\ showBuild' = ~showBuild
          /\ build' = IF showBuild' /\ build = "failed" THEN "empty" ELSE build
          /\ UNCHANGED <<target,page,tab,detail,phase>> /\ Schedule(FALSE)
Navigate == /\ page' = ~page
            /\ UNCHANGED <<target,tab,detail,phase,build,showBuild>> /\ Schedule(FALSE)
Finish(v) ==
    /\ job # "idle"
    /\ detail' = IF current /\ job = "detail" THEN v ELSE detail
    /\ phase' = IF current /\ job = "phase" /\ page THEN v ELSE phase
    /\ build' = IF current /\ job = "build" THEN v ELSE build
    /\ UNCHANGED <<target,page,tab,showBuild>>
    /\ job' = Needed' /\ current' = (job' # "idle")
LoaderStep == Navigate \/ Toggle \/ (\E t \in BOOLEAN : Select(t)) \/ (\E b \in Tabs : Configure(b)) \/
        (\E v \in (IF job = "detail" THEN Ready ELSE {"ready"}) \cup {"failed"} : Finish(v))
\* One representative rule or attribute disclosure. All formats open locally from cached detail.
ToggleDoc == /\ page /\ detail = "documented"
             /\ docOpen' = ~docOpen /\ UNCHANGED loader
Next == ToggleDoc \/ (LoaderStep /\ docOpen' = (docOpen /\ detail' = "documented"))
DocHasDetail == docOpen => target /\ detail = "documented"
OpeningIsLocal == [][(~docOpen /\ docOpen') => UNCHANGED loader]_vars
Spec == Init /\ [][Next]_vars
NoBusyLeak == job = "idle" => Needed = "idle"
PhaseAfterDetail == current /\ job = "phase" => target /\ tab # "definition" /\ detail \in Ready
BuildAfterDetail == current /\ job = "build" => target /\ detail \in Ready /\ build = "empty"
NoDetailReload == detail \in Ready => ~(current /\ job = "detail")
BuildOnlyFromQuery == [][(build # "ready" /\ build' = "ready") =>
                          current /\ job = "build"]_vars
NoRetiredPublication == [][(~current \/ job = "idle") =>
                            (detail' \in Ready => detail' = detail) /\
                            (build' = "ready" => build = "ready") /\
                            (phase' = "ready" => phase = "ready")]_vars
=============================================================================
