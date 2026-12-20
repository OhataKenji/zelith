---- MODULE Navigation ----
\* One active workspace. TargetNavigation checks target details separately.
\* HistoryFilter expands the representative filters and chart day below.
EXTENDS Naturals, Sequences
CONSTANT Capacity
VARIABLES entries, cursor, remembered
vars == <<entries, cursor, remembered>>
Current == entries[cursor]
History(filter, id) == [page |-> "history", filter |-> filter, id |-> id]
Chart(result, split) == [page |-> "analytics", result |-> result, split |-> split]
Query(kind) == [page |-> "query", kind |-> kind]
Module(key) == [page |-> "modules", key |-> key]
Defaults == [workspace |-> [page |-> "workspace"], targets |-> [page |-> "targets"],
             modules |-> Module("root"), query |-> Query("query"),
             analytics |-> Chart("all", FALSE), history |-> History("all", "auto")]

Init ==
  /\ entries = <<Defaults.workspace>>
  /\ cursor = 1
  /\ remembered = Defaults

Apply(d) == remembered' = [remembered EXCEPT ![d.page] = d]

Push(d) ==
  IF d = Current THEN UNCHANGED vars
  ELSE /\ entries' = Append(SubSeq(entries, IF cursor = Capacity THEN 2 ELSE 1, cursor), d)
       /\ cursor' = Len(entries')
       /\ Apply(d)

Replace(d) ==
  /\ entries' = [entries EXCEPT ![cursor] = d]
  /\ UNCHANGED cursor
  /\ Apply(d)

Menu == \E p \in DOMAIN Defaults : Push(remembered[p])
Edit ==
  CASE Current.page = "query" -> \E k \in {"query", "cquery"} : Replace(Query(k))
    [] Current.page = "analytics" ->
         \/ \E r \in {"all", "failed"} : Replace(Chart(r, Current.split))
         \/ Replace(Chart(Current.result, ~Current.split))
    [] Current.page = "history" ->
         \E f \in {"all", "running"} :
           Replace(History(f, IF f = "running" /\ Current.id = "B" THEN "auto" ELSE Current.id))
    [] OTHER -> FALSE

\* A is first whenever both rows are visible. B is outside Running.
Pick ==
  CASE Current.page = "modules" -> \E k \in {"root", "dep"} : Push(Module(k))
    [] Current.page = "history" ->
         \E id \in (IF Current.filter = "running" THEN {"A"} ELSE {"A","B"}) :
           LET d == History(Current.filter, id)
           IN IF Current.id = "auto" /\ id = "A" THEN Replace(d) ELSE Push(d)
    [] OTHER -> FALSE

Day ==
  /\ Current.page = "analytics"
  /\ Push(History(IF Current.result = "failed" THEN "failedDay" ELSE "day", "auto"))

Move(i) ==
  /\ i \in DOMAIN entries
  /\ cursor' = i
  /\ UNCHANGED entries
  /\ Apply(entries[i])

Travel == Move(cursor - 1) \/ Move(cursor + 1)
Next == Menu \/ Edit \/ Pick \/ Day \/ Travel
Spec == Init /\ [][Next]_vars

ValidHistory ==
  /\ Len(entries) <= Capacity
  /\ cursor \in DOMAIN entries
  /\ remembered[Current.page] = Current

MenuRestoresView ==
  [][Menu => /\ UNCHANGED remembered
             /\ Current' = remembered[Current'.page]
             /\ (Current' = Current \/ cursor' = Len(entries'))]_vars

PickUpdatesHistory ==
  [][Pick =>
       IF Current.page = "history" /\ Current.id = "auto" /\ Current'.id = "A"
       THEN /\ UNCHANGED <<cursor, Len(entries)>>
            /\ \A i \in DOMAIN entries : i # cursor => entries'[i] = entries[i]
       ELSE IF Current' = Current THEN UNCHANGED vars
            ELSE /\ cursor' = Len(entries')
                 /\ SubSeq(entries', 1, cursor'-1) =
                      SubSeq(entries, IF cursor = Capacity THEN 2 ELSE 1, cursor)]_vars

EditKeepsNeighbors ==
  [][Edit => /\ UNCHANGED <<cursor, Len(entries), Current.page>>
             /\ \A i \in DOMAIN entries : i # cursor => entries'[i] = entries[i]]_vars

IndependentViews ==
  [][\A p \in DOMAIN Defaults : p # Current'.page => remembered'[p] = remembered[p]]_vars

DayAddsHistory ==
  [][Day => /\ cursor' = Len(entries')
            /\ entries'[cursor'-1] = Current
            /\ Current'.page = "history" /\ Current'.id = "auto"
            /\ Current'.filter = IF Current.result = "failed" THEN "failedDay" ELSE "day"]_vars

MoveRestoresView ==
  [][Travel => /\ UNCHANGED entries
               /\ Current' = entries[cursor']
               /\ remembered'[Current'.page] = entries[cursor']]_vars
====
