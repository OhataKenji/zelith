---- MODULE CompareNavigation ----
\* Exercise Navigation's stacks within History. A is the automatic first row.
EXTENDS Navigation
Detail(id) == [page |-> "history", id |-> id, tab |-> "all", right |-> "none"]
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

\* DiagnosticFlow admits only a successful read from the active panel.
Commit(id) ==
  /\ Current.tab = "compare"
  /\ LET d == [Current EXCEPT !.right = id]
     IN IF Current.right = "none" THEN Replace(d) ELSE Push(d)

CompareSpec == Start /\ [][Row \/ Tab \/ (\E i \in {"A", "B"} : Commit(i)) \/ Travel]_vars

CommitUpdatesHistory ==
  [][\A i \in {"A", "B"} : Commit(i) =>
       /\ Current' = [Current EXCEPT !.right = i]
       /\ CASE Current.right = i -> UNCHANGED vars
            [] Current.right = "none" ->
                 /\ UNCHANGED <<cursor, Len(entries)>>
                 /\ \A j \in DOMAIN entries : j # cursor => entries'[j] = entries[j]
            [] OTHER -> /\ cursor' = Len(entries')
                        /\ entries'[cursor'-1] = Visit]_vars

SelectionOwnsComparison ==
  [][Row \/ Tab =>
       IF Left' = Left THEN UNCHANGED <<back, forward, Current.right>>
       ELSE Current' = Detail(Left')]_vars
====
