------------------------------ MODULE ModuleTree ------------------------------
EXTENDS Naturals, Sequences
\* a and b share c. Returning from c to a is a cycle only under a.
Keys == {"a","b","c"}
Dependencies == [root |-> <<"a","b">>, a |-> <<"c">>, b |-> <<"c">>, c |-> <<"a">>]
Cycles == [root |-> <<>>, a |-> <<>>, b |-> <<>>, c |-> <<"root">>]
Children(k) == Dependencies[k] \o Cycles[k]
VARIABLES top, expanded
vars == <<top, expanded>>

\* Each row reads the module at Last(p), counting only dependencies and extensionUsages.
\* This metadata is fixed for the graph and independent of the expanded paths.
Last(p) == p[Len(p)]
Cycle(p) == (Len(p) > 1 /\ Last(p) = "root") \/ \E i \in 1..(Len(p)-1) : p[i] = Last(p)
RECURSIVE Walk(_, _)
Walk(parent, keys) ==
    IF keys = <<>> THEN <<>>
    ELSE LET p == Append(parent, Head(keys))
             nested == IF p \in expanded /\ ~Cycle(p) THEN Walk(p, Children(Last(p))) ELSE <<>>
         IN <<p>> \o nested \o Walk(parent, Tail(keys))
Rows == Walk(<<>>, SelectSeq(<<"root","a","b","c">>, LAMBDA k : k \in top))
Shown == {Rows[i] : i \in DOMAIN Rows}

Init == top = {"root"} /\ expanded = {<<"root">>}
Search == top' \in {{"root"}} \cup SUBSET Keys /\ UNCHANGED expanded
Toggle(p) == /\ ~Cycle(p) /\ UNCHANGED top
             /\ expanded' = IF p \in expanded THEN expanded \ {p} ELSE expanded \cup {p}
Spec == Init /\ [][Search \/ (\E p \in Shown : Toggle(p))]_vars

TopLevel == {p \in Shown : Len(p) = 1} = {<<k>> : k \in top}
RootChildren == top = {"root"} =>
    (IF <<"root">> \in expanded THEN {<<"root","a">>, <<"root","b">>} \subseteq Shown
     ELSE Shown = {<<"root">>})
ParentFirst == \A j \in DOMAIN Rows : Len(Rows[j]) > 1 =>
    \E i \in 1..(j-1) : Rows[i] = SubSeq(Rows[j],1,Len(Rows[j])-1) /\ Rows[i] \in expanded
Branches == \A p \in Shown :
    IF Cycle(p) THEN p \notin expanded
    ELSE LET deps == Children(Last(p))
         IN {k \in Keys \cup {"root"} : Append(p,k) \in Shown}
            = IF p \in expanded THEN {deps[i] : i \in DOMAIN deps} ELSE {}
SearchKeepsPaths == [][top' # top => UNCHANGED expanded]_vars
=============================================================================
