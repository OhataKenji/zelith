-------------------------- MODULE HistorySelection --------------------------
\* A row update changes list membership without navigating away from a detail.
\* history_selection.test.ts checks Visible against filterInvocations.
Ids == {"A","B"}
Kinds == {"missing","success","failure","query","otherDay","live"}
\* Both rows belong to the launching workspace. Repository and All include it.
Modes == [status : {"all","failed","running"}, cmd : {"core","all","query"},
          day : BOOLEAN, scope : {"repository","local","other"}]
Default == [status |-> "all", cmd |-> "core", day |-> FALSE, scope |-> "repository"]
Reveal == [Default EXCEPT !.cmd = "all"]
None == "none"
VARIABLES rows, mode, page, id, anchor
vars == <<rows,mode,page,id,anchor>>
Init == /\ rows = [i \in Ids |-> "missing"] /\ mode = Default
        /\ page = FALSE /\ id = None /\ anchor = None
Visible(r,m) == {i \in Ids :
    /\ r[i] # "missing" /\ m.scope # "other"
    /\ CASE m.status = "running" -> r[i] = "live"
          [] m.status = "failed" -> r[i] = "failure"
          [] OTHER -> TRUE
    /\ CASE m.cmd = "core" -> r[i] # "query"
          [] m.cmd = "query" -> r[i] = "query"
          [] OTHER -> TRUE
    /\ m.day => r[i] \in {"success","failure","query","live"}}
Update(i,k) ==
    /\ rows' = [rows EXCEPT ![i] = k]
    /\ UNCHANGED <<mode,page,id,anchor>>
Filter(m) ==
    /\ page /\ mode' = m /\ UNCHANGED <<rows,page>>
    /\ id' = IF mode.scope = m.scope /\ id \in Visible(rows,m) THEN id ELSE None
    /\ anchor' = id'
Navigate ==
    /\ page' = ~page /\ UNCHANGED <<rows,mode,id,anchor>>
Open(i) ==
    /\ page' = TRUE /\ id' = i /\ anchor' = i
    /\ mode' = IF i \in Visible(rows,mode) THEN mode ELSE Reveal
    /\ UNCHANGED rows
ChartDay(m) ==
    /\ m.day /\ m.status = "all" /\ mode' = m /\ page' = TRUE
    /\ id' = None /\ anchor' = None /\ UNCHANGED rows
List == /\ page /\ id' = None /\ UNCHANGED <<page,rows,mode,anchor>>
LaunchFits(i) ==
    \/ i \in Visible(rows,mode)
    \/ /\ rows[i] = "missing" \/ mode.status = "running"
       /\ mode.scope # "other"
       /\ ~mode.day /\ mode.status # "failed" /\ mode.cmd # "query"
\* The reply carries a post-launch snapshot. Update supplies the newest
\* accepted revision before focus is chosen; missing may mean already exited.
Start(i) ==
    /\ rows[i] \in {"missing","live","success","failure","otherDay"}
    /\ page' = TRUE /\ UNCHANGED rows
    /\ mode' = IF LaunchFits(i) THEN mode ELSE Default
    /\ id' = IF mode'.status = "running" /\ i \notin Visible(rows,mode')
             THEN None ELSE i
    /\ anchor' = id'
Next == List \/ Navigate \/ (\E i \in Ids, k \in Kinds : Update(i,k))
        \/ (\E m \in Modes : Filter(m)) \/ (\E i \in Ids : Open(i) \/ Start(i)) \/ (\E m \in Modes : ChartDay(m))
Spec == Init /\ [][Next]_vars
TypeOK == /\ id \in Ids \cup {None} /\ page \in BOOLEAN
          /\ mode \in Modes /\ rows \in [Ids -> Kinds]
RefreshKeepsDetail == [][rows' # rows => id' = id /\ mode' = mode]_vars
RunningLaunch == [][\A i \in Ids : Start(i) /\ mode'.status = "running" =>
    id' = IF rows[i] = "live" THEN i ELSE None]_vars
FilterSelection == [][\A m \in Modes : Filter(m) =>
    id' = None \/ id' \in Visible(rows,m)]_vars
ListStaysList == [][id = None /\ (Navigate \/ (\E m \in Modes : Filter(m)) \/
    (\E i \in Ids, k \in Kinds : Update(i,k))) => id' = None]_vars
ChartSelection == [][\A m \in Modes : ChartDay(m) =>
    id' = None /\ anchor' = None]_vars
FocusedRow == IF anchor \in Visible(rows,mode) THEN anchor ELSE None
RestoreRow == [][List /\ id # None =>
                 /\ mode' = mode
                 /\ FocusedRow' = IF id \in Visible(rows,mode) THEN id ELSE None]_vars
KeepLaunchFilter == [][\A i \in Ids : Start(i) /\ rows[i] = "missing" /\ ~mode.day /\
                       mode.status \in {"all","running"} /\ mode.cmd \in {"all","core"} =>
                       mode' = IF mode.scope \in {"repository","local"} THEN mode ELSE Default]_vars
=============================================================================
