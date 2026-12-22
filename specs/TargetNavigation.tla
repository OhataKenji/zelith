---- MODULE TargetNavigation ----
\* Restrict Navigation to visits within Targets, starting without a selection.
EXTENDS Naturals, Sequences
CONSTANT Capacity
Items == {"package", "a", "b"}
Tabs == {"definition", "configured", "actions"}
VARIABLES entries, cursor
vars == <<entries, cursor>>
Empty == [item |-> "none", tab |-> "definition", build |-> FALSE]
Current == entries[cursor]

Init == entries = <<Empty>> /\ cursor = 1

TabFor(item) ==
  LET past == {i \in 1..(cursor-1) : entries[i].item = item}
      future == {i \in (cursor+1)..Len(entries) : entries[i].item = item}
  IN IF past # {} THEN entries[CHOOSE i \in past : \A j \in past : i >= j].tab
     ELSE IF future # {} THEN entries[CHOOSE i \in future : \A j \in future : i <= j].tab
     ELSE "definition"

Pick(item) ==
  IF item = Current.item THEN UNCHANGED vars
  ELSE LET destination == [item |-> item, tab |-> TabFor(item), build |-> FALSE]
           visited == SubSeq(entries, 1, cursor)
       IN /\ entries' = Append(IF cursor = Capacity THEN Tail(visited) ELSE visited,
                               destination)
          /\ cursor' = Len(entries')

Replace(destination) ==
  /\ entries' = [entries EXCEPT ![cursor] = destination]
  /\ UNCHANGED cursor

Edit ==
  \/ \E t \in Tabs : Replace([Current EXCEPT !.tab = t])
  \/ /\ Current.item \in {"a", "b"}
     /\ Replace([Current EXCEPT !.build = ~@])

Move(back) ==
  /\ UNCHANGED entries
  /\ cursor' = IF back THEN cursor - 1 ELSE cursor + 1
  /\ cursor' \in DOMAIN entries

Next == (\E i \in Items : Pick(i)) \/ Edit \/ Move(TRUE) \/ Move(FALSE)
Spec == Init /\ [][Next]_vars

ValidHistory ==
  /\ Len(entries) <= Capacity
  /\ cursor \in DOMAIN entries
  /\ \A i \in DOMAIN entries : entries[i].item = "package" => ~entries[i].build
  /\ \A i \in 2..Len(entries) : entries[i].item # entries[i-1].item

PickUpdatesHistory ==
  [][\A i \in Items : Pick(i) =>
       IF i = Current.item THEN UNCHANGED vars
       ELSE /\ cursor' = Len(entries')
            /\ Current'.item = i /\ Current'.tab = TabFor(i) /\ ~Current'.build
            /\ SubSeq(entries', 1, cursor'-1) =
                 SubSeq(entries, IF cursor = Capacity THEN 2 ELSE 1, cursor)]_vars

EditKeepsNeighbors ==
  [][Edit => /\ UNCHANGED <<cursor, Len(entries), Current.item>>
             /\ (UNCHANGED Current.tab \/ UNCHANGED Current.build)
             /\ \A i \in DOMAIN entries : i # cursor => entries'[i] = entries[i]]_vars

MoveRestoresDestination ==
  [][\A back \in BOOLEAN : Move(back) =>
       /\ UNCHANGED entries
       /\ Current' = entries[IF back THEN cursor - 1 ELSE cursor + 1]]_vars
====
