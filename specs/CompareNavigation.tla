---- MODULE CompareNavigation ----
\* Exercise Navigation's stacks within History. A is the automatic first row.
EXTENDS Navigation
\* "all" represents both tabs that can display a failed test log.
Logs == {"//:test"} \X {"debug", "opt"}
Detail(id) == [page |-> "history", id |-> id, tab |-> "all", right |-> "none", log |-> <<>>]
Left == IF Current.id = "auto" THEN "A" ELSE Current.id

Start ==
  /\ back = <<>> /\ forward = <<>>
  /\ path = "left" /\ page = "history"
  /\ pages = [Defaults EXCEPT !.history = Detail("auto")]

Row ==
  \E id \in {"A", "B"} :
    IF id = Left THEN Replace([Current EXCEPT !.id = id]) ELSE Push(Detail(id))

Tab ==
  \E t \in {"all", "compare"} : Replace([Current EXCEPT !.tab = t, !.id = Left])

Toggle(key) ==
  /\ Current.tab = "all"
  /\ Replace([Current EXCEPT !.id = Left, !.log = IF @ = key THEN <<>> ELSE key])

\* DiagnosticFlow admits only a successful read from the active panel.
Commit(id) ==
  /\ Current.tab = "compare"
  /\ LET d == [Current EXCEPT !.right = id]
     IN IF Current.right = "none" THEN Replace(d) ELSE Push(d)

DetailStep == Row \/ Tab \/ Travel \/ (\E k \in Logs : Toggle(k))
              \/ (\E i \in {"A", "B"} : Commit(i))
CompareSpec == Start /\ [][DetailStep]_vars

CommitUpdatesHistory ==
  [][\A i \in {"A", "B"} : Commit(i) =>
       /\ Current' = [Current EXCEPT !.right = i]
       /\ CASE Current.right = i -> UNCHANGED vars
            [] Current.right = "none" ->
                 /\ UNCHANGED <<cursor, Len(entries)>>
                 /\ \A j \in DOMAIN entries : j # cursor => entries'[j] = entries[j]
            [] OTHER -> /\ cursor' = Len(entries')
                        /\ entries'[cursor'-1] = Visit]_vars

SelectionOwnsDetail ==
  [][Row \/ Tab =>
       IF Left' = Left THEN UNCHANGED <<back, forward, Current.right, Current.log>>
       ELSE Current' = Detail(Left')]_vars

ToggleUpdatesVisit ==
  [][\A k \in Logs : Toggle(k) =>
       /\ UNCHANGED <<back, forward, Current.right, Left>>
       /\ Current'.id = Left
       /\ Current'.log = IF Current.log = k THEN <<>> ELSE k]_vars
====
