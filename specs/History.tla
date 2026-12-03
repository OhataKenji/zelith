------------------------------ MODULE History ------------------------------
EXTENDS Naturals

\* One workspace object, not one path. Switching away retires this object;
\* opening the same path later creates another instance.
Filters == {"core", "test"}
Days == {"range", "day1", "day2"}
Criteria == Filters \X Days
VARIABLES phase, live, outstanding, owed, criteria, fresh, result, selected
vars == <<phase, live, outstanding, owed, criteria, fresh, result, selected>>
Init == /\ phase = "idle" /\ live = TRUE /\ outstanding = 0 /\ owed = FALSE
        /\ criteria = <<"core", "range">> /\ fresh = FALSE /\ result = "none" /\ selected = FALSE

Queue == /\ phase' = IF phase = "idle" THEN "reading" ELSE "queued"
         /\ outstanding' = 1 /\ owed' = (outstanding > 0)
Request == /\ live /\ Queue
           /\ fresh' = ((outstanding = 0) \/ fresh)
           /\ UNCHANGED <<live, criteria, result, selected>>

\* Fresh abstracts identity, not equality of the criteria tuple.
\* Editing A -> B -> A never makes the first A reply current again.
Change(c) == /\ live /\ c \in Criteria /\ Queue /\ criteria' = c
             /\ fresh' = (outstanding = 0) /\ result' = "none" /\ selected' = FALSE
             /\ UNCHANGED live
EditFromHistory(f) == Change(<<f, "range">>)
EditFromAnalytics(f) == Change(<<f, "range">>)
DrillDown(d) == Change(<<criteria[1], d>>)
ClearDay == /\ criteria[2] # "range" /\ DrillDown("range")

Reply(value) == /\ outstanding > 0
                /\ LET follow == live /\ phase = "queued"
                   IN /\ phase' = IF follow THEN "reading" ELSE "idle"
                      /\ outstanding' = IF follow THEN 1 ELSE 0
                      /\ fresh' = follow
                /\ IF live /\ fresh
                      THEN /\ result' = value
                           /\ selected' = IF value = "failure" THEN selected ELSE value = "rows"
                      ELSE UNCHANGED <<result, selected>>
                /\ owed' = FALSE /\ UNCHANGED <<live, criteria>>
Settle == \E value \in {"rows", "empty", "failure"} : Reply(value)
Retire == /\ live /\ live' = FALSE /\ owed' = FALSE
          /\ UNCHANGED <<phase, outstanding, criteria, fresh, result, selected>>
Quiescent == /\ ~live /\ outstanding = 0 /\ UNCHANGED vars
Next == Request \/ Settle \/ Retire \/ Quiescent \/ ClearDay
        \/ (\E f \in Filters : EditFromHistory(f) \/ EditFromAnalytics(f))
        \/ (\E d \in Days \ {"range"} : DrillDown(d))
Spec == Init /\ [][Next]_vars /\ WF_vars(Settle)

SingleFlight == outstanding \in 0..1
Accounting == live => /\ (phase = "idle") = (outstanding = 0)
                      /\ (phase = "queued") = owed
FollowUp == owed ~> ~owed
ServeQueued == [][live /\ live' /\ owed /\ ~owed' =>
                   phase' = "reading" /\ outstanding' = 1]_vars
NoStalePublication == [][Settle /\ (~live \/ ~fresh) =>
                           UNCHANGED <<result, selected>>]_vars
DayPreservesFilter == [][(ClearDay \/ (\E d \in Days \ {"range"} : DrillDown(d))) =>
                          criteria'[1] = criteria[1]]_vars
ChangeClearsList == [][(\E c \in Criteria : Change(c)) =>
                        result' = "none" /\ ~selected']_vars
=============================================================================
