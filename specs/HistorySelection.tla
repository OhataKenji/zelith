-------------------------- MODULE HistorySelection --------------------------
\* session.ts calls nextHistorySelection in invocation.ts on a core push,
\* history reply, page entry or filter edit. HistoryRow supplies two ordered
\* projected rows, A before B; order stands for recent or longest-first.
\* Day membership includes live rows started on that date.
\* The six representative row kinds and their allowed memberships are also
\* exercised against the production decision in history_selection.test.ts.
Ids == {"A","B"}
Kinds == {"missing","success","failure","query","otherDay","live"}
Modes == [status : {"all","failed","running"}, cmd : {"core","all","query"}, day : BOOLEAN]
Default == [status |-> "all", cmd |-> "core", day |-> FALSE]
Reveal == [Default EXCEPT !.cmd = "all"]
None == "none"
VARIABLES rows, mode, page, id, anchor, expanded
vars == <<rows,mode,page,id,anchor,expanded>>
Init == /\ rows = [i \in Ids |-> "missing"] /\ mode = Default
        /\ page = FALSE /\ id = None /\ anchor = None /\ expanded = FALSE
Visible(r,m) == {i \in Ids :
    /\ r[i] # "missing"
    /\ CASE m.status = "running" -> r[i] = "live"
          [] m.status = "failed" -> r[i] = "failure"
          [] OTHER -> TRUE
    /\ CASE m.cmd = "core" -> r[i] # "query"
          [] m.cmd = "query" -> r[i] = "query"
          [] OTHER -> TRUE
    /\ m.day => r[i] \in {"success","failure","query","live"}}
Pick(r,m,keep) ==
    LET v == Visible(r,m) IN
    IF id \in v THEN id
    ELSE IF id # None /\ id \notin {i \in Ids : r[i] # "missing"} /\ keep /\ m.status # "running"
         THEN id ELSE None
Update(i,k) ==
    /\ rows' = [rows EXCEPT ![i] = k] /\ UNCHANGED <<mode,page,anchor,expanded>>
    /\ id' = IF page THEN Pick(rows',mode,TRUE) ELSE id
Filter(m) ==
    /\ page /\ mode' = m /\ id' = Pick(rows,m,FALSE) /\ UNCHANGED <<rows,page>>
    /\ anchor' = id' /\ expanded' = FALSE
Navigate ==
    /\ page' = ~page /\ id' = IF page' THEN Pick(rows,mode,TRUE) ELSE id
    /\ UNCHANGED <<rows,mode,anchor,expanded>>
Open(i) ==
    /\ page' = TRUE /\ id' = i /\ anchor' = i
    /\ mode' = IF i \in Visible(rows,mode) THEN mode ELSE Reveal
    /\ expanded' = (expanded /\ i \in Visible(rows,mode))
    /\ UNCHANGED rows
ChartDay(m) ==
    /\ m.day /\ mode' = m /\ page' = TRUE
    /\ id' = None /\ anchor' = None /\ expanded' = FALSE /\ UNCHANGED rows
List == /\ page /\ id' = None /\ UNCHANGED <<page,rows,mode,anchor,expanded>>
\* Two batches stand for the initial window and its expansion.
Expand == /\ page /\ id = None /\ expanded' = TRUE
          /\ UNCHANGED <<page,rows,mode,id,anchor>>
LaunchFits(i) ==
    \/ i \in Visible(rows,mode)
    \/ /\ rows[i] = "missing" \/ mode.status = "running"
       /\ ~mode.day /\ mode.status # "failed" /\ mode.cmd # "query"
\* The reply carries a post-launch snapshot. Update supplies the newest
\* accepted revision before focus is chosen; missing may mean already exited.
Start(i) ==
    /\ rows[i] \in {"missing","live","success","failure","otherDay"}
    /\ page' = TRUE /\ UNCHANGED rows
    /\ mode' = IF LaunchFits(i) THEN mode ELSE Default
    /\ expanded' = (expanded /\ LaunchFits(i))
    /\ id' = IF mode'.status = "running" /\ i \notin Visible(rows,mode')
             THEN None ELSE i
    /\ anchor' = id'
Next == List \/ Expand \/ Navigate \/ (\E i \in Ids, k \in Kinds : Update(i,k))
        \/ (\E m \in Modes : Filter(m)) \/ (\E i \in Ids : Open(i) \/ Start(i)) \/ (\E m \in Modes : ChartDay(m))
Spec == Init /\ [][Next]_vars
TypeOK == /\ id \in Ids \cup {None} /\ page \in BOOLEAN
          /\ mode \in Modes /\ rows \in [Ids -> Kinds]
RunningSelection == page /\ mode.status = "running" =>
    id = None \/ id \in Visible(rows,mode)
SelectedRowMatches == page /\ id \in Ids =>
                      rows[id] = "missing" \/ id \in Visible(rows,mode)
ListStaysList == [][id = None /\ (Navigate \/ (\E m \in Modes : Filter(m)) \/
    (\E i \in Ids, k \in Kinds : Update(i,k))) => id' = None]_vars
ChartSelection == [][\A m \in Modes : ChartDay(m) =>
    id' = None /\ anchor' = None /\ ~expanded']_vars
FocusedRow == IF anchor \in Visible(rows,mode) THEN anchor ELSE None
RestoreRow ==
  [][/\ List /\ id # None =>
         /\ FocusedRow' = (IF id \in Visible(rows,mode) THEN id ELSE None)
         /\ UNCHANGED expanded
     /\ \A i \in Visible(rows,mode) : Open(i) => UNCHANGED expanded]_vars
KeepLaunchFilter == [][\A i \in Ids : Start(i) /\ rows[i] = "missing" /\ ~mode.day /\
                       mode.status \in {"all","running"} /\ mode.cmd \in {"all","core"} => mode' = mode]_vars
KeepPinned == [][page /\ page' /\ rows' # rows /\ id \in Ids /\ mode.status # "running" /\
                 rows[id] = "missing" /\ rows'[id] = "missing" => id' = id]_vars
KeepVisible == [][page /\ rows # rows' /\ id \in Visible(rows',mode) => id' = id]_vars
=============================================================================
