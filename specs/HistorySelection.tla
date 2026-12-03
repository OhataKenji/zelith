-------------------------- MODULE HistorySelection --------------------------
\* session.ts calls nextHistorySelection in invocation.ts on a core push,
\* history reply, page entry or filter edit. HistoryRow supplies two ordered
\* projected rows, A before B; order stands for recent or longest-first.
\* Chart membership represents the day/workspace/recorded result/pattern tuple.
\* The six representative row kinds and their allowed memberships are also
\* exercised against the production decision in history_selection.test.ts.
Ids == {"A","B"}
Kinds == {"missing","success","failure","query","otherDay","live"}
Modes == [status : {"all","failed","running"}, cmd : {"core","all","query"}, day : BOOLEAN]
Default == [status |-> "all", cmd |-> "core", day |-> FALSE]
Reveal == [Default EXCEPT !.cmd = "all"]
None == "none"
VARIABLES rows, mode, page, id
vars == <<rows,mode,page,id>>
Init == /\ rows = [i \in Ids |-> "missing"] /\ mode = Default
        /\ page = FALSE /\ id = None
Visible(r,m) == {i \in Ids :
    /\ r[i] # "missing"
    /\ CASE m.status = "running" -> r[i] = "live"
          [] m.status = "failed" -> r[i] = "failure"
          [] OTHER -> TRUE
    /\ CASE m.cmd = "core" -> r[i] # "query"
          [] m.cmd = "query" -> r[i] = "query"
          [] OTHER -> TRUE
    /\ m.day => r[i] \in {"success","failure","query"}}
First(v) == IF "A" \in v THEN "A" ELSE IF "B" \in v THEN "B" ELSE None
Pick(r,m,keep) ==
    LET v == Visible(r,m) IN
    IF id \in v THEN id
    ELSE IF id # None /\ id \notin {i \in Ids : r[i] # "missing"} /\ keep /\ m.status # "running"
         THEN id ELSE First(v)
Update(i,k) ==
    /\ rows' = [rows EXCEPT ![i] = k] /\ UNCHANGED <<mode,page>>
    /\ id' = IF page THEN Pick(rows',mode,TRUE) ELSE id
Filter(m) ==
    /\ page /\ mode' = m /\ id' = Pick(rows,m,FALSE) /\ UNCHANGED <<rows,page>>
Navigate ==
    /\ page' = ~page /\ id' = IF page' THEN Pick(rows,mode,TRUE) ELSE id
    /\ UNCHANGED <<rows,mode>>
Open(i) ==
    /\ page' = TRUE /\ id' = i
    /\ mode' = IF i \in Visible(rows,mode) THEN mode ELSE Reveal
    /\ UNCHANGED rows
ChartDay(m) ==
    /\ m.day /\ mode' = m /\ page' = TRUE
    /\ id' = First(Visible(rows,m)) /\ UNCHANGED rows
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
    /\ id' = IF mode'.status = "running" /\ i \notin Visible(rows,mode')
             THEN First(Visible(rows,mode')) ELSE i
Next == Navigate \/ (\E i \in Ids, k \in Kinds : Update(i,k))
        \/ (\E m \in Modes : Filter(m)) \/ (\E i \in Ids : Open(i) \/ Start(i)) \/ (\E m \in Modes : ChartDay(m))
Spec == Init /\ [][Next]_vars
TypeOK == /\ id \in Ids \cup {None} /\ page \in BOOLEAN
          /\ mode \in Modes /\ rows \in [Ids -> Kinds]
RunningSelection == page /\ mode.status = "running" =>
    IF Visible(rows,mode) = {} THEN id = None ELSE id \in Visible(rows,mode)
SelectedRowMatches == page /\ id \in Ids =>
                      rows[id] = "missing" \/ id \in Visible(rows,mode)
HasSelection == page /\ Visible(rows,mode) # {} => id # None
ChartSelection == [][\A m \in Modes : ChartDay(m) => id' = First(Visible(rows,m))]_vars
KeepLaunchFilter == [][\A i \in Ids : Start(i) /\ rows[i] = "missing" /\ ~mode.day /\
                       mode.status \in {"all","running"} /\ mode.cmd \in {"all","core"} => mode' = mode]_vars
KeepPinned == [][page /\ page' /\ rows' # rows /\ id \in Ids /\ mode.status # "running" /\
                 rows[id] = "missing" /\ rows'[id] = "missing" => id' = id]_vars
KeepVisible == [][page /\ rows # rows' /\ id \in Visible(rows',mode) => id' = id]_vars
=============================================================================
