----------------------------- MODULE Analytics -----------------------------
\* AnalyticsView's visibility/IPC boundary and createAnalytics's workspace
\* instance. The same command arguments appear under a known and an unknown root.
\* Workspace None selects the current repository, "*" all workspaces.
CONSTANT Tokens, None, Unknown
Roots == {"app", Unknown}
Filters == [root: Roots \cup {None}, workspace: {"selected", "*", None}, commandArguments: {"//:test", None}]
VARIABLES jobs, owner, latest, visible, input, chart, drilled, phase, breakdown
queryState == <<jobs,owner,latest,visible,input,chart,drilled,phase>>
vars == <<queryState,breakdown>>
Pending == {t \in Tokens : jobs[t] # None}
Init == /\ jobs = [t \in Tokens |-> None] /\ owner = "idle" /\ latest = None
        /\ breakdown = "result"
        /\ visible = FALSE /\ input \in Filters /\ chart = None /\ drilled = None /\ phase = "empty"
Request(t,f) == /\ owner # "disposed" /\ t \in Tokens \ Pending
                /\ jobs' = [jobs EXCEPT ![t] = f] /\ owner' = t /\ latest' = t
                /\ input' = f /\ phase' = "loading" /\ UNCHANGED <<chart,drilled>>
Load(t,f) == /\ visible /\ Request(t,f) /\ UNCHANGED visible
\* Invalid drafts stay in the form and do not trigger a transition.
Hide == /\ visible /\ visible' = FALSE /\ UNCHANGED <<jobs,owner,latest,input,chart,drilled,phase>>
Activate(t) == /\ ~visible /\ owner # "disposed" /\ visible' = TRUE
               /\ Request(t,input)
\* A hidden history notification creates no work. Hiding a view leaves any
\* request already admitted free to finish and cache its response.
Notify(t) == IF visible THEN Load(t,input) ELSE UNCHANGED vars
ClickDay == /\ visible /\ phase = "ready" /\ owner = "idle"
            /\ drilled' = chart /\ visible' = FALSE
            /\ UNCHANGED <<jobs,owner,latest,input,chart,phase>>
Selected(f,r) == f.root = r /\ f.commandArguments = "//:test"
ClickRow(t,r) ==
    /\ input.workspace # "*"
    /\ phase = "ready" /\ (input.root = None \/ input.root = r)
    /\ Load(t, [input EXCEPT !.root = r, !.commandArguments = IF Selected(input,r) THEN None ELSE "//:test"])
Reply(t,ok) == /\ t \in Pending /\ jobs' = [jobs EXCEPT ![t] = None]
               /\ IF t = owner
                  THEN /\ owner' = "idle" /\ phase' = IF ok THEN "ready" ELSE "failed"
                       /\ chart' = IF ok THEN jobs[t] ELSE None
                  ELSE UNCHANGED <<owner,phase,chart>>
               /\ UNCHANGED <<latest,visible,input,drilled>>
Dispose == /\ owner # "disposed" /\ owner' = "disposed" /\ latest' = None
           /\ visible' = FALSE /\ UNCHANGED <<jobs,phase,input,chart,drilled>>
Settle(t) == \E ok \in BOOLEAN : Reply(t,ok)
QueryStep == Hide \/ ClickDay \/ Dispose \/
        (\E t \in Tokens : Activate(t) \/ Notify(t) \/ Settle(t) \/
          (\E r \in Roots : ClickRow(t,r)) \/ (\E f \in Filters : Load(t,f)))
ChangeBreakdown == /\ visible /\ UNCHANGED queryState
                   /\ breakdown' = IF breakdown = "result" THEN "workspace" ELSE "result"
Next == ChangeBreakdown \/ (QueryStep /\ UNCHANGED breakdown)
Spec == Init /\ [][Next]_vars /\ \A t \in Tokens : WF_queryState(Settle(t))
LocalBreakdown == [][breakdown' # breakdown => UNCHANGED queryState]_vars
Owned == owner \in Pending \cup {"idle","disposed"}
\* The chart and summary share one reply. Only the chart can stay on
\* screen while the replacement request is pending.
Cards == IF visible /\ phase = "ready" THEN chart ELSE None
CurrentSummary == Cards = IF visible /\ owner = "idle" /\ chart # None THEN input ELSE None
NoStalePublication == [][\A t \in Pending \ Pending' :
                          t # latest => UNCHANGED <<owner,phase,chart>>]_vars
Frozen == [][owner = "disposed" => UNCHANGED <<phase,chart,drilled>>]_vars
Drain == (owner = "disposed") ~> (Pending = {})
VisibleAdmission == [][Pending' \ Pending # {} => visible']_vars
ReloadOnShow == [][~visible /\ visible' /\ input \in Filters =>
                   Pending' \ Pending # {} /\ input' = input]_vars
RankingSelection == [][\A t \in Tokens, r \in Roots : ClickRow(t,r) =>
    /\ input.workspace # "*"
    /\ input'.root = r
    /\ UNCHANGED input.workspace
    /\ (input'.commandArguments = None) = Selected(input,r)]_vars
DisplayedDrilldown == [][drilled # drilled' => visible /\ drilled' = chart]_vars
=============================================================================
