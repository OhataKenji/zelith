---- MODULE TargetNavigation ----
\* Follow existing links from app to tool to lib in one workspace.
EXTENDS Naturals, Sequences
CONSTANT Capacity
Items == {"package", "app", "tool", "lib"}
Tabs == {"definition", "configured"}
Dependency == [app |-> "tool", tool |-> "lib"]
Flags == {"default", "opt"}
Checksums(flags) == IF flags = "default" THEN {"T1", "E1"} ELSE {"T2", "E2"}
VARIABLES entries, cursor
vars == <<entries, cursor>>
Top(item, flags) == [item |-> item, tab |-> "definition", build |-> FALSE,
                     flags |-> flags, root |-> item, checksum |-> "top"]
Current == entries[cursor]
Pinned == Current.checksum # "top"

Init == entries = <<Top("none", "default")>> /\ cursor = 1

Push(destination) ==
  LET visited == SubSeq(entries, 1, cursor)
  IN /\ entries' = Append(IF cursor = Capacity THEN Tail(visited) ELSE visited,
                          destination)
     /\ cursor' = Len(entries')

Pick(item) ==
  IF item = Current.item /\ ~Pinned THEN UNCHANGED vars
  ELSE Push(Top(item, Current.flags))

\* A Direct dependencies row supplies the checksum for the next label.
Open(checksum) ==
  /\ Current.tab = "configured" /\ Current.item \in DOMAIN Dependency
  /\ Push([Current EXCEPT !.item = Dependency[Current.item],
                          !.checksum = checksum, !.build = FALSE])

Replace(destination) ==
  /\ entries' = [entries EXCEPT ![cursor] = destination]
  /\ UNCHANGED cursor

Edit ==
  /\ Current.item \in Items \ {"package"}
  /\ \/ \E t \in Tabs : Replace([Current EXCEPT !.tab = t])
     \/ /\ Current.tab = "definition"
        /\ Replace([Current EXCEPT !.build = ~@])

Apply(flags) ==
  /\ Current.tab = "configured"
  /\ IF flags = Current.flags THEN UNCHANGED vars
     ELSE Replace([Current EXCEPT !.flags = flags, !.root = Current.item, !.checksum = "top"])

Move(back) ==
  /\ UNCHANGED entries
  /\ cursor' = IF back THEN cursor - 1 ELSE cursor + 1
  /\ cursor' \in DOMAIN entries

Next == (\E i \in Items : Pick(i)) \/ (\E c \in Checksums(Current.flags) : Open(c))
        \/ Edit \/ (\E f \in Flags : Apply(f)) \/ Move(TRUE) \/ Move(FALSE)
Spec == Init /\ [][Next]_vars

ValidHistory ==
  /\ Len(entries) <= Capacity
  /\ cursor \in DOMAIN entries
  /\ \A i \in DOMAIN entries :
       LET d == entries[i] IN
       /\ d.item = "package" => ~d.build
       /\ IF d.checksum = "top" THEN d.root = d.item
          ELSE d.root \in DOMAIN Dependency /\ d.checksum \in Checksums(d.flags)

NewVisit ==
  /\ cursor' = Len(entries')
  /\ SubSeq(entries', 1, cursor'-1) =
       SubSeq(entries, IF cursor = Capacity THEN 2 ELSE 1, cursor)

\* The preview selects its sample binary from the empty target view.
PreviewShowsAttributes ==
  [][Current.item = "none" /\ Pick("app") =>
       Current'.tab = "definition" /\ ~Current'.build]_vars

PickUpdatesHistory ==
  [][\A i \in Items : Pick(i) =>
       IF i = Current.item /\ ~Pinned THEN UNCHANGED vars
       ELSE NewVisit /\ Current' = Top(i, Current.flags)]_vars

OpensConfiguration ==
  [][\A c \in Checksums(Current.flags) : Open(c) =>
       /\ NewVisit /\ UNCHANGED <<Current.root, Current.flags>>
       /\ Current'.item = Dependency[Current.item] /\ Current'.checksum = c
       /\ Current'.tab = "configured" /\ ~Current'.build]_vars

EditKeepsNeighbors ==
  [][Edit \/ (\E f \in Flags : Apply(f)) =>
       /\ UNCHANGED <<cursor, Len(entries), Current.item>>
       /\ (Edit => UNCHANGED <<Current.flags, Current.root, Current.checksum>>)
       /\ (UNCHANGED Current.tab \/ UNCHANGED Current.build)
       /\ \A i \in DOMAIN entries : i # cursor => entries'[i] = entries[i]]_vars

ChangedFlagsClearPin ==
  [][\A f \in Flags : Apply(f) =>
       /\ Current'.flags = f /\ UNCHANGED <<Current.tab, Current.build>>
       /\ IF f = Current.flags THEN UNCHANGED vars ELSE ~Pinned']_vars

MoveRestoresDestination ==
  [][\A back \in BOOLEAN : Move(back) =>
       /\ UNCHANGED entries
       /\ Current' = entries[IF back THEN cursor - 1 ELSE cursor + 1]]_vars
====
