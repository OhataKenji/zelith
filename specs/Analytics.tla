----------------------------- MODULE Analytics -----------------------------
\* AnalyticsView's visibility/IPC boundary and createAnalytics's workspace
\* instance. One pattern appears under both a known root and a workspace
\* without a root. A second edit can leave an earlier chart on screen.
CONSTANT Tokens, None
Filters == [root: {"app", None}, workspace: {"main", "legacy", None}, pattern: {"//:test", None}]
Rows == {[root |-> "app", workspace |-> "main"], [root |-> None, workspace |-> "legacy"]}
VARIABLES jobs, owner, latest, visible, input, chart, drilled, phase
vars == <<jobs,owner,latest,visible,input,chart,drilled,phase>>
Pending == {t \in Tokens : jobs[t] # None}
Init == /\ jobs = [t \in Tokens |-> None] /\ owner = "idle" /\ latest = None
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
InScope(f,r) == /\ (f.root = None \/ f.root = r.root)
                /\ (f.workspace = None \/ f.workspace = r.workspace)
Selected(f,r) == f.root = r.root /\ (r.root # None \/ f.workspace = r.workspace) /\ f.pattern = "//:test"
ClickRow(t,r) ==
    /\ phase = "ready" /\ InScope(input,r)
    /\ Load(t, IF Selected(input,r) THEN [input EXCEPT !.pattern = None]
               ELSE [root |-> r.root, pattern |-> "//:test",
                     workspace |-> IF r.root = None THEN r.workspace ELSE input.workspace])
Reply(t,ok) == /\ t \in Pending /\ jobs' = [jobs EXCEPT ![t] = None]
               /\ IF t = owner
                  THEN /\ owner' = "idle" /\ phase' = IF ok THEN "ready" ELSE "failed"
                       /\ chart' = IF ok THEN jobs[t] ELSE None
                  ELSE UNCHANGED <<owner,phase,chart>>
               /\ UNCHANGED <<latest,visible,input,drilled>>
Dispose == /\ owner # "disposed" /\ owner' = "disposed" /\ latest' = None
           /\ visible' = FALSE /\ UNCHANGED <<jobs,phase,input,chart,drilled>>
Settle(t) == \E ok \in BOOLEAN : Reply(t,ok)
Next == Hide \/ ClickDay \/ Dispose \/
        (\E t \in Tokens : Activate(t) \/ Notify(t) \/ Settle(t) \/
          (\E r \in Rows : ClickRow(t,r)) \/ (\E f \in Filters : Load(t,f)))
Spec == Init /\ [][Next]_vars /\ \A t \in Tokens : WF_vars(Settle(t))
Owned == owner \in Pending \cup {"idle","disposed"}
NoStalePublication == [][\A t \in Pending \ Pending' :
                          t # latest => UNCHANGED <<owner,phase,chart>>]_vars
Frozen == [][owner = "disposed" => UNCHANGED <<phase,chart,drilled>>]_vars
Drain == (owner = "disposed") ~> (Pending = {})
VisibleAdmission == [][Pending' \ Pending # {} => visible']_vars
ReloadOnShow == [][~visible /\ visible' /\ input \in Filters =>
                   Pending' \ Pending # {} /\ input' = input]_vars
RankingSelection == [][\A t \in Tokens, r \in Rows : ClickRow(t,r) =>
    /\ input'.root = r.root
    /\ (r.root = None => input'.workspace = r.workspace)
    /\ (r.root # None => UNCHANGED input.workspace)
    /\ (input'.pattern = None) = Selected(input,r)]_vars
DisplayedDrilldown == [][drilled # drilled' => visible /\ drilled' = chart]_vars
=============================================================================
