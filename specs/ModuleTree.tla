------------------------------ MODULE ModuleTree ------------------------------
EXTENDS Naturals, Sequences

\* b is an unexpanded reference under a and has no children there.
Keys == {"a","b","c"}
Last(p) == p[Len(p)]
Children(p) ==
    CASE Last(p) = "root" -> <<"a","b">>
      [] Last(p) = "a" -> <<"b">>
      [] Last(p) = "b" /\ "a" \notin {p[i] : i \in DOMAIN p} -> <<"c">>
      [] OTHER -> <<>>

VARIABLES top, expanded, phase, collapsed
graph == <<top, expanded>>
vars == <<graph, phase, collapsed>>
\* The Explain result for c shows root -> b -> c. Graph can be restored
\* before Bazel responds, in which case the pending result is abandoned.
Explaining == phase = "shown"
Start == IF Explaining THEN {"root"} ELSE top
Open(p) == IF Explaining THEN p \notin collapsed ELSE p \in expanded
BranchesAt(p) == IF Explaining /\ p = <<"root">> THEN <<"b">> ELSE Children(p)

RECURSIVE Walk(_, _)
Walk(parent, keys) ==
    IF keys = <<>> THEN <<>>
    ELSE LET p == Append(parent, Head(keys))
             nested == IF Open(p) THEN Walk(p, BranchesAt(p)) ELSE <<>>
         IN <<p>> \o nested \o Walk(parent, Tail(keys))
Rows == Walk(<<>>, SelectSeq(<<"root","a","b","c">>, LAMBDA k : k \in Start))
Shown == {Rows[i] : i \in DOMAIN Rows}

Init == top = {"root"} /\ expanded = {<<"root">>} /\ phase = "graph" /\ collapsed = {}
InGraph == phase \in {"graph", "abandoned"}
Search == /\ InGraph /\ top' \in {{"root"}} \cup SUBSET Keys
          /\ UNCHANGED <<expanded, phase, collapsed>>
Flip(paths, p) == IF p \in paths THEN paths \ {p} ELSE paths \cup {p}
Toggle(p) == /\ BranchesAt(p) # <<>> /\ UNCHANGED <<top, phase>>
             /\ IF Explaining THEN collapsed' = Flip(collapsed, p) /\ UNCHANGED expanded
                ELSE InGraph /\ expanded' = Flip(expanded, p) /\ UNCHANGED collapsed
Explain == /\ phase \in {"graph", "failed", "shown"} /\ phase' = "pending"
           /\ collapsed' = {} /\ UNCHANGED graph
Return == /\ ~InGraph /\ phase' = IF phase = "pending" THEN "abandoned" ELSE "graph"
          /\ collapsed' = {} /\ UNCHANGED graph
Reply == /\ phase \in {"pending", "abandoned"}
         /\ IF InGraph THEN phase' = "graph" ELSE phase' \in {"shown", "failed"}
         /\ UNCHANGED <<graph, collapsed>>
Spec == Init /\ [][Search \/ (\E p \in Shown : Toggle(p)) \/ Explain \/ Return \/ Reply]_vars

TopLevel == {p \in Shown : Len(p) = 1} = {<<k>> : k \in Start}
RootChildren == InGraph /\ top = {"root"} =>
    (IF <<"root">> \in expanded THEN {<<"root","a">>, <<"root","b">>} \subseteq Shown
     ELSE Shown = {<<"root">>})
ParentFirst == \A j \in DOMAIN Rows : Len(Rows[j]) > 1 =>
    \E i \in 1..(j-1) : Rows[i] = SubSeq(Rows[j],1,Len(Rows[j])-1) /\ Open(Rows[i])
Branches == \A p \in Shown :
    LET direct == SelectSeq(Rows, LAMBDA q : Len(q) = Len(p)+1 /\ SubSeq(q,1,Len(p)) = p)
    IN [i \in DOMAIN direct |-> Last(direct[i])] = IF Open(p) THEN BranchesAt(p) ELSE <<>>
SearchKeepsPaths == [][top' # top => UNCHANGED expanded]_vars
ExplainKeepsGraph == [][(~InGraph \/ ~InGraph') => UNCHANGED graph]_vars
LateReply == [][(phase = "abandoned" /\ Reply) => InGraph' /\ Rows' = Rows]_vars
StartsOpen == [][(~Explaining /\ Explaining') => <<"root","b","c">> \in Shown']_vars
=============================================================================
