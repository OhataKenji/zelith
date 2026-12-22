---- MODULE Navigation ----
\* Two registered paths share one history. TargetNavigation checks target details separately.
\* HistoryFilter expands the representative filters and chart day below.
EXTENDS Naturals, Sequences
CONSTANT Capacity
Paths == {"left", "right"}
VARIABLES back, page, pages, forward, path
vars == <<back, page, pages, forward, path>>
Current == pages[page]
Visit == [workspace |-> path, view |-> Current]

\* Observe the visit sequence independently of how each action changes the stacks.
entries == back \o <<Visit>> \o forward
cursor == Len(back) + 1

History(filter, id) == [page |-> "history", filter |-> filter, id |-> id]
Chart(result, split) == [page |-> "analytics", result |-> result, split |-> split]
Query(kind) == [page |-> "query", kind |-> kind]
Module(key) == [page |-> "modules", key |-> key]
Defaults == [workspace |-> [page |-> "workspace"], targets |-> [page |-> "targets"],
             modules |-> Module("none"), query |-> Query("query"),
             analytics |-> Chart("all", FALSE), history |-> History("all", "auto"),
             settings |-> [page |-> "settings"]]

Init ==
  /\ back = <<>>
  /\ path = "left"
  /\ page = "workspace"
  /\ pages = Defaults
  /\ forward = <<>>

Replace(d) ==
  /\ pages' = [pages EXCEPT ![d.page] = d]
  /\ UNCHANGED <<back, page, forward, path>>

Open(w, d) ==
  /\ path' = w
  /\ page' = d.page
  /\ LET slots == IF w = path THEN pages ELSE Defaults
     IN pages' = [slots EXCEPT ![d.page] = d]

PushAt(w, d) ==
  IF w = path /\ d = Current THEN UNCHANGED vars
  ELSE /\ back' = Append(IF Len(back) = Capacity - 1 THEN Tail(back) ELSE back, Visit)
       /\ forward' = <<>>
       /\ Open(w, d)

Push(d) == PushAt(path, d)
Switch == \E w \in Paths \ {path} : PushAt(w, Defaults[page])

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

Restore(v) == Open(v.workspace, v.view)
Travel ==
  \/ /\ back # <<>>
     /\ Restore(back[Len(back)])
     /\ back' = SubSeq(back, 1, Len(back) - 1)
     /\ forward' = <<Visit>> \o forward
  \/ /\ forward # <<>>
     /\ Restore(Head(forward))
     /\ back' = Append(back, Visit)
     /\ forward' = Tail(forward)

Next == Switch \/ Menu \/ Edit \/ Pick \/ Day \/ Travel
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
  [][\A p \in DOMAIN Defaults : p # Current'.page =>
       pages'[p] = IF path' = path THEN pages[p] ELSE Defaults[p]]_vars

DayAddsHistory ==
  [][Day => /\ cursor' = Len(entries')
            /\ entries'[cursor'-1] = Visit
            /\ Current'.page = "history" /\ Current'.id = "auto"
            /\ Current'.filter = IF Current.result = "failed" THEN "failedDay" ELSE "day"]_vars

SwitchAddsVisit ==
  [][Switch => /\ path' # path /\ pages' = Defaults /\ page' = page
               /\ cursor' = Len(entries') /\ entries'[cursor'-1] = Visit]_vars

MoveRestoresView ==
  [][Travel => /\ UNCHANGED entries
               /\ cursor' \in {cursor - 1, cursor + 1}
               /\ Visit' = entries[cursor']]_vars
====
