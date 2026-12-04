----------------------------- MODULE Analytics -----------------------------
\* AnalyticsView's visibility/IPC boundary and createAnalytics's workspace
\* instance. Filters abstract full resolved date/workspace/cmd/outcome/pattern
\* tuples. A second edit can leave a chart drawn from the earlier tuple.
CONSTANT Tokens
Filters == {"core","query"}
None == "none"
VARIABLES jobs, owner, latest, visible, input, chart, drilled, phase
vars == <<jobs,owner,latest,visible,input,chart,drilled,phase>>
Pending == {t \in Tokens : jobs[t] # None}
Init == /\ jobs = [t \in Tokens |-> None] /\ owner = "idle" /\ latest = None
        /\ visible = FALSE /\ input \in Filters /\ chart = None /\ drilled = None /\ phase = "empty"
Request(t,f) == /\ owner # "disposed" /\ t \in Tokens \ Pending
                /\ jobs' = [jobs EXCEPT ![t] = f] /\ owner' = t /\ latest' = t
                /\ input' = f /\ phase' = "loading" /\ UNCHANGED <<chart,drilled>>
Load(t,f) == /\ visible /\ Request(t,f) /\ UNCHANGED visible
Invalidate == /\ visible /\ owner # "disposed" /\ owner' = "idle" /\ latest' = None
              /\ input' = "invalid" /\ chart' = None /\ phase' = "empty"
              /\ UNCHANGED <<jobs,visible,drilled>>
Hide == /\ visible /\ visible' = FALSE /\ UNCHANGED <<jobs,owner,latest,input,chart,drilled,phase>>
Activate(t) == /\ ~visible /\ owner # "disposed" /\ visible' = TRUE
               /\ IF input \in Filters THEN Request(t,input)
                  ELSE UNCHANGED <<jobs,owner,latest,input,chart,drilled,phase>>
\* A hidden history notification creates no work. Hiding a view leaves any
\* request already admitted free to finish and cache its response.
Notify(t) == IF visible /\ input \in Filters THEN Load(t,input) ELSE UNCHANGED vars
ClickDay == /\ visible /\ phase = "ready" /\ chart # None /\ owner # "disposed"
            /\ drilled' = chart /\ visible' = FALSE
            /\ UNCHANGED <<jobs,owner,latest,input,chart,phase>>
Reply(t,ok) == /\ t \in Pending /\ jobs' = [jobs EXCEPT ![t] = None]
               /\ IF t = owner
                  THEN /\ owner' = "idle" /\ phase' = IF ok THEN "ready" ELSE "failed"
                       /\ chart' = IF ok THEN jobs[t] ELSE None
                  ELSE UNCHANGED <<owner,phase,chart>>
               /\ UNCHANGED <<latest,visible,input,drilled>>
Dispose == /\ owner # "disposed" /\ owner' = "disposed" /\ latest' = None
           /\ visible' = FALSE /\ UNCHANGED <<jobs,phase,input,chart,drilled>>
Settle(t) == \E ok \in BOOLEAN : Reply(t,ok)
Next == Hide \/ Invalidate \/ ClickDay \/ Dispose \/
        (\E t \in Tokens : Activate(t) \/ Notify(t) \/ Settle(t) \/ (\E f \in Filters : Load(t,f)))
Spec == Init /\ [][Next]_vars /\ \A t \in Tokens : WF_vars(Settle(t))
Owned == owner \in Pending \cup {"idle","disposed"}
NoStalePublication == [][\A t \in Pending \ Pending' :
                          t # latest => UNCHANGED <<owner,phase,chart>>]_vars
Frozen == [][owner = "disposed" => UNCHANGED <<phase,chart,drilled>>]_vars
Drain == (owner = "disposed") ~> (Pending = {})
VisibleAdmission == [][Pending' \ Pending # {} => visible']_vars
ReloadOnShow == [][~visible /\ visible' /\ input \in Filters =>
                   Pending' \ Pending # {} /\ input' = input]_vars
DisplayedDrilldown == [][drilled # drilled' => visible /\ phase = "ready" /\ drilled' = chart /\ chart = input]_vars
=============================================================================
