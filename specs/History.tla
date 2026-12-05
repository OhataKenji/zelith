------------------------------ MODULE History ------------------------------
EXTENDS Naturals, Sequences

\* One workspace object, not one path. Switching away retires this object;
\* opening the same path later creates another instance.
Filters == {"core", "test"}
Days == {"range", "day1", "day2"}
Criteria == Filters \X Days
Ids == {"A", "B"}
Lists == {<<>>, <<"A">>, <<"B">>, <<"A", "B">>, <<"B", "A">>}
None == <<"none", "none">>
VARIABLES phase, live, outstanding, owed, criteria, fresh, error, rows, onHistory, selection
vars == <<phase, live, outstanding, owed, criteria, fresh, error, rows, onHistory, selection>>
Init == /\ phase = "idle" /\ live = TRUE /\ outstanding = 0 /\ owed = FALSE
        /\ criteria = <<"core", "range">> /\ fresh = FALSE /\ error = FALSE /\ rows = <<>>
        /\ onHistory \in BOOLEAN /\ selection = None

Reconcile(list, visible) ==
    IF ~visible \/ selection[1] = "explicit" \/
       (\E i \in DOMAIN list : list[i] = selection[2])
    THEN selection
    ELSE IF list = <<>> THEN None ELSE <<"automatic", Head(list)>>

Navigate == /\ live /\ onHistory' = ~onHistory
            /\ selection' = Reconcile(rows, onHistory')
            /\ UNCHANGED <<phase, live, outstanding, owed, criteria, fresh, error, rows>>
Open(id) == /\ live /\ onHistory' = TRUE /\ selection' = <<"explicit", id>>
            /\ UNCHANGED <<phase, live, outstanding, owed, criteria, fresh, error, rows>>

Queue == /\ phase' = IF phase = "idle" THEN "reading" ELSE "queued"
         /\ outstanding' = 1 /\ owed' = (outstanding > 0)
Request == /\ live /\ Queue
           /\ fresh' = ((outstanding = 0) \/ fresh)
           /\ error' = FALSE
           /\ UNCHANGED <<live, criteria, rows, selection, onHistory>>

\* Fresh abstracts identity, not equality of the criteria tuple.
\* Editing A -> B -> A never makes the first A reply current again.
Change(c, visible) == /\ live /\ c \in Criteria /\ Queue /\ criteria' = c
                      /\ fresh' = (outstanding = 0) /\ error' = FALSE /\ rows' = <<>> /\ selection' = None
                      /\ onHistory' = visible /\ UNCHANGED live
EditFromHistory(f) == /\ onHistory /\ Change(<<f, "range">>, TRUE)
EditFromAnalytics(f) == /\ ~onHistory /\ Change(<<f, "range">>, FALSE)
DrillDown(d) == Change(<<criteria[1], d>>, TRUE)
ClearDay == /\ criteria[2] # "range" /\ Change(<<criteria[1], "range">>, onHistory)

Reply(value, outcome) ==
    /\ outstanding > 0
    /\ LET follow == live /\ phase = "queued"
       IN /\ phase' = IF follow THEN "reading" ELSE "idle"
          /\ outstanding' = IF follow THEN 1 ELSE 0
          /\ fresh' = follow
          /\ error' = IF follow THEN FALSE
                      ELSE IF live /\ fresh THEN outcome # "ok" ELSE error
    /\ (IF live /\ fresh
        THEN LET nextRows == IF outcome = "ok" THEN value ELSE rows
             IN /\ rows' = nextRows
                /\ selection' = IF outcome = "transportError" THEN selection
                                 ELSE Reconcile(nextRows, onHistory)
        ELSE UNCHANGED <<rows, selection>>)
    /\ owed' = FALSE
    /\ UNCHANGED <<live, criteria, onHistory>>
Settle == (\E value \in Lists : Reply(value, "ok")) \/
          (\E outcome \in {"storeError", "transportError"} : Reply(<<>>, outcome))
Retire == /\ live /\ live' = FALSE /\ owed' = FALSE
          /\ UNCHANGED <<phase, outstanding, criteria, fresh, error, rows, selection, onHistory>>
Quiescent == /\ ~live /\ outstanding = 0 /\ UNCHANGED vars
Next == Request \/ Settle \/ Retire \/ Quiescent \/ ClearDay \/ Navigate
        \/ (\E id \in Ids : Open(id))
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
                           UNCHANGED <<rows, selection, error>>]_vars
DayPreservesFilter == [][(ClearDay \/ (\E d \in Days \ {"range"} : DrillDown(d))) =>
                          criteria'[1] = criteria[1]]_vars
ChangeClearsList == [][(\E c \in Criteria, visible \in BOOLEAN : Change(c,visible)) =>
                        rows' = <<>> /\ selection' = None]_vars
ExplicitSurvivesReply == [][Settle /\ selection[1] = "explicit" =>
                            selection' = selection]_vars
ReadClearsError == phase # "idle" => ~error
AutomaticIsInList == onHistory /\ selection[1] = "automatic" =>
                     \E i \in DOMAIN rows : rows[i] = selection[2]
=============================================================================
