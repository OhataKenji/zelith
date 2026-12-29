--------------------------- MODULE TargetLoader ----------------------------
\* One workspace object, downstream of TargetSnapshot. A selection owns
\* detail and BUILD. Tab or flag changes retire only a tab read.
\* One retired job may still occupy the shared slot (ws.targetBusy).
VARIABLES kind, page, tab, detail, tabData, build, showBuild, job, current, expanded
loader == <<kind,page,tab,detail,tabData,build,showBuild,job,current>>
vars == <<loader, expanded>>
Tabs == {"ruleClass","definition","actions","configured"}
\* RuleInfo can be present even when there is no documentation to open.
Ready == {"plain","ruleInfo","documented"}
target == kind = "rule"
ReadJob == IF kind = "package" THEN "package" ELSE "detail"
Init == /\ expanded = FALSE
        /\ kind = "none" /\ page = TRUE /\ tab = "definition"
        /\ detail = "empty" /\ tabData = "empty" /\ job = "idle" /\ current = FALSE
        /\ build = "empty" /\ showBuild = FALSE

InspectorJob ==
    CASE tab = "ruleClass" -> "idle"
      [] tab = "definition" -> IF showBuild /\ build = "empty" THEN "build" ELSE "idle"
      [] OTHER -> IF tabData = "empty" THEN "tabData" ELSE "idle"

Needed == CASE kind = "none" \/ ~page -> "idle"
            [] detail = "empty" -> ReadJob
            [] detail \in Ready -> InspectorJob
            [] OTHER -> "idle"
Schedule(retire) ==
    IF job = "idle"
    THEN /\ job' = Needed' /\ current' = (job' # "idle")
    ELSE /\ job' = job /\ current' = (current /\ ~retire)

\* Back/forward may restore BUILD for the new selection.
Select(t) == /\ kind' = t /\ detail' = "empty" /\ tabData' = "empty"
             /\ build' = "empty" /\ showBuild' \in (IF t = "rule" THEN BOOLEAN ELSE {FALSE})
             /\ UNCHANGED <<page,tab>> /\ Schedule(TRUE)
RetryDetail == detail' = IF detail = "failed" THEN "empty" ELSE detail
Configure(b) == /\ target /\ page /\ tab' = b /\ tabData' = "empty" /\ RetryDetail
                /\ UNCHANGED <<kind,page,build,showBuild>> /\ Schedule(job = "tabData")
Toggle == /\ target /\ page /\ detail \in Ready /\ tab = "definition"
          /\ showBuild' = ~showBuild
          /\ build' = IF showBuild' /\ build = "failed" THEN "empty" ELSE build
          /\ UNCHANGED <<kind,page,tab,detail,tabData>> /\ Schedule(FALSE)
Navigate == /\ page' = ~page
            /\ IF page' THEN RetryDetail ELSE UNCHANGED detail
            /\ UNCHANGED <<kind,tab,tabData,build,showBuild>> /\ Schedule(FALSE)
Finish(v) ==
    /\ job # "idle"
    /\ detail' = IF current /\ job = ReadJob THEN v ELSE detail
    /\ tabData' = IF current /\ job = "tabData" /\ page THEN v ELSE tabData
    /\ build' = IF current /\ job = "build" THEN v ELSE build
    /\ UNCHANGED <<kind,page,tab,showBuild>>
    /\ job' = Needed' /\ current' = (job' # "idle")
LoaderStep == Navigate \/ Toggle \/ (\E t \in {"none","rule","package"} : Select(t)) \/ (\E b \in Tabs : Configure(b)) \/
        (\E v \in (IF job = "detail" THEN Ready ELSE {"ready"}) \cup {"failed"} : Finish(v))
\* Package rows and rule attributes expand from the current query.
CanExpand == page /\ ((kind = "package" /\ detail = "ready") \/
                      detail = "documented" \/ (tab = "ruleClass" /\ detail = "ruleInfo"))
ToggleDisclosure == /\ CanExpand /\ expanded' = ~expanded /\ UNCHANGED loader
Next == ToggleDisclosure \/ (LoaderStep /\ expanded' = (expanded /\ tab' = tab /\ CanExpand'))
ExpansionHasDetail == expanded => CanExpand
RetryOnReturn == [][~page /\ page' /\ detail = "failed" => job' = ReadJob /\ current']_vars
VisibleDispatch == [][current' /\ (~current \/ job' # job) => page']_vars
OpeningIsLocal == [][(~expanded /\ expanded') => UNCHANGED loader]_vars
Spec == Init /\ [][Next]_vars
PackageRead == kind = "package" =>
    /\ (current => job = "package")
    /\ detail \in {"empty", "failed", "ready"}
    /\ (detail = "ready" => Needed = "idle")
PackagePublication == [][(kind' = "package" /\ detail' = "ready" /\ detail # "ready") =>
                         current /\ job = "package"]_vars
NoBusyLeak == job = "idle" => Needed = "idle"
TabReadAfterDetail == current /\ job = "tabData" =>
                      target /\ tab \in {"configured","actions"} /\ detail \in Ready
RuleClassIsLocal == tab = "ruleClass" /\ detail \in Ready => Needed = "idle"
\* The header and the tab both select Rule class through Configure.
HeaderOpensRuleClass == page /\ target /\ detail # "failed" =>
    ENABLED (Next /\ tab' = "ruleClass" /\ page' /\ target' /\ detail' = detail)
BuildAfterDetail == current /\ job = "build" => target /\ detail \in Ready /\ build = "empty"
NoDetailReload == detail \in Ready \cup {"ready"} => ~(current /\ job = ReadJob)
BuildOnlyFromQuery == [][(build # "ready" /\ build' = "ready") =>
                          current /\ job = "build"]_vars
CurrentDetailPublishes == [][\A v \in Ready :
    (current /\ job = "detail" /\ Finish(v)) => detail' = v]_vars
NoRetiredPublication == [][(~current \/ job = "idle") =>
                            (detail' \in Ready => detail' = detail) /\
                            (build' = "ready" => build = "ready") /\
                            (tabData' = "ready" => tabData = "ready")]_vars
=============================================================================
