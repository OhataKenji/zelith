---- MODULE Navigation ----
\* One active workspace. TargetNavigation checks target details separately.
\* HistoryFilter expands the representative filters and chart day below.
EXTENDS Naturals, Sequences
CONSTANT Capacity
VARIABLES back, page, pages, forward
vars == <<back, page, pages, forward>>
Current == pages[page]

\* Observe the visit sequence independently of how each action changes the stacks.
entries == back \o <<Current>> \o forward
cursor == Len(back) + 1

History(filter, id) == [page |-> "history", filter |-> filter, id |-> id]
Chart(result, split) == [page |-> "analytics", result |-> result, split |-> split]
Query(kind) == [page |-> "query", kind |-> kind]
Module(key) == [page |-> "modules", key |-> key]
Defaults == [workspace |-> [page |-> "workspace"], targets |-> [page |-> "targets"],
             modules |-> Module("root"), query |-> Query("query"),
             analytics |-> Chart("all", FALSE), history |-> History("all", "auto")]

Init ==
  /\ back = <<>>
  /\ page = "workspace"
  /\ pages = Defaults
  /\ forward = <<>>

Replace(d) ==
  /\ pages' = [pages EXCEPT ![d.page] = d]
  /\ UNCHANGED <<back, page, forward>>

Open(d) ==
  /\ page' = d.page
  /\ pages' = [pages EXCEPT ![d.page] = d]

Push(d) ==
  IF d = Current THEN UNCHANGED vars
  ELSE /\ back' = Append(IF Len(back) = Capacity - 1 THEN Tail(back) ELSE back, Current)
       /\ forward' = <<>>
       /\ Open(d)

Menu == \E p \in DOMAIN Defaults : Push(pages[p])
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

Travel ==
  \/ /\ back # <<>>
     /\ Open(back[Len(back)])
     /\ back' = SubSeq(back, 1, Len(back) - 1)
     /\ forward' = <<Current>> \o forward
  \/ /\ forward # <<>>
     /\ Open(Head(forward))
     /\ back' = Append(back, Current)
     /\ forward' = Tail(forward)

Next == Menu \/ Edit \/ Pick \/ Day \/ Travel
Spec == Init /\ [][Next]_vars

ValidHistory ==
  /\ Len(entries) <= Capacity
  /\ cursor \in DOMAIN entries
  /\ DOMAIN pages = DOMAIN Defaults
  /\ \A p \in DOMAIN pages : pages[p].page = p

MenuRestoresView ==
  [][Menu => /\ UNCHANGED pages
             /\ Current' = pages[Current'.page]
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
  [][\A p \in DOMAIN Defaults : p # Current'.page => pages'[p] = pages[p]]_vars

DayAddsHistory ==
  [][Day => /\ cursor' = Len(entries')
            /\ entries'[cursor'-1] = Current
            /\ Current'.page = "history" /\ Current'.id = "auto"
            /\ Current'.filter = IF Current.result = "failed" THEN "failedDay" ELSE "day"]_vars

MoveRestoresView ==
  [][Travel => /\ UNCHANGED entries
               /\ cursor' \in {cursor - 1, cursor + 1}
               /\ Current' = entries[cursor']]_vars
====
