---- MODULE TargetNavigation ----
\* One workspace. A switch starts a new, empty history.
EXTENDS Naturals, Sequences
CONSTANT Capacity
Items == {"package", "a", "b"}
Tabs == {"definition", "actions"}
VARIABLES entries, cursor
vars == <<entries, cursor>>
Empty == [item |-> "none", tab |-> "definition", source |-> FALSE]
Current == IF cursor = 0 THEN Empty ELSE entries[cursor]

Init == entries = <<>> /\ cursor = 0
Reset == entries' = <<>> /\ cursor' = 0

Pick(item) ==
  IF item = Current.item THEN UNCHANGED vars
  ELSE LET destination == [item |-> item, tab |-> Current.tab, source |-> FALSE]
           visited == SubSeq(entries, 1, cursor)
       IN /\ entries' = Append(IF cursor = Capacity THEN Tail(visited) ELSE visited,
                               destination)
          /\ cursor' = Len(entries')

Replace(destination) ==
  /\ cursor > 0
  /\ entries' = [entries EXCEPT ![cursor] = destination]
  /\ UNCHANGED cursor

Edit ==
  \/ \E t \in Tabs : Replace([Current EXCEPT !.tab = t])
  \/ /\ Current.item \in {"a", "b"}
     /\ Replace([Current EXCEPT !.source = ~@])

Move(back) ==
  /\ UNCHANGED entries
  /\ cursor' = IF back THEN cursor - 1 ELSE cursor + 1
  /\ cursor' \in DOMAIN entries

Next == Reset \/ (\E i \in Items : Pick(i)) \/ Edit \/ Move(TRUE) \/ Move(FALSE)
Spec == Init /\ [][Next]_vars

ValidHistory ==
  /\ Len(entries) <= Capacity
  /\ IF entries = <<>> THEN cursor = 0 ELSE cursor \in DOMAIN entries
  /\ \A i \in DOMAIN entries : entries[i].item = "package" => ~entries[i].source
  /\ \A i \in 2..Len(entries) : entries[i].item # entries[i-1].item

PickUpdatesHistory ==
  [][\A i \in Items : Pick(i) =>
       IF i = Current.item THEN UNCHANGED vars
       ELSE /\ cursor' = Len(entries')
            /\ Current'.item = i /\ Current'.tab = Current.tab /\ ~Current'.source
            /\ SubSeq(entries', 1, cursor'-1) =
                 SubSeq(entries, IF cursor = Capacity THEN 2 ELSE 1, cursor)]_vars

EditKeepsNeighbors ==
  [][Edit => /\ UNCHANGED <<cursor, Len(entries), Current.item>>
             /\ (UNCHANGED Current.tab \/ UNCHANGED Current.source)
             /\ \A i \in DOMAIN entries : i # cursor => entries'[i] = entries[i]]_vars

MoveRestoresDestination ==
  [][\A back \in BOOLEAN : Move(back) =>
       /\ UNCHANGED entries
       /\ Current' = entries[IF back THEN cursor - 1 ELSE cursor + 1]]_vars
====
