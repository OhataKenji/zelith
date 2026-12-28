------------------------------ MODULE ModuleTree ------------------------------
EXTENDS Naturals, Sequences

\* The root and a dependency use the same extension with different repos.
\* b is an unexpanded reference under a and has no children there.
Keys == {"a","b"}
Last(p) == p[Len(p)]
Children(p) ==
    CASE Last(p) = "root" -> <<"dependencies","extensionUsages">>
      [] Last(p) = "a" -> <<"dependencies","extensionUsages">>
      [] Last(p) = "dependencies" -> IF p[Len(p)-1] = "root" THEN <<"a","b">> ELSE <<"b">>
      [] Last(p) = "extensionUsages" -> <<"tools">>
      [] Last(p) = "tools" -> <<"used_repos">>
      [] Last(p) = "used_repos" -> IF p[Len(p)-3] = "root" THEN <<"jq_arm64">> ELSE <<"jq_amd64">>
      [] OTHER -> <<>>

VARIABLES top, expanded
vars == <<top, expanded>>

RECURSIVE Walk(_, _)
Walk(parent, keys) ==
    IF keys = <<>> THEN <<>>
    ELSE LET p == Append(parent, Head(keys))
             nested == IF p \in expanded THEN Walk(p, Children(p)) ELSE <<>>
         IN <<p>> \o nested \o Walk(parent, Tail(keys))
Rows == Walk(<<>>, SelectSeq(<<"root","a","b">>, LAMBDA k : k \in top))
Shown == {Rows[i] : i \in DOMAIN Rows}

Init == top = {"root"} /\ expanded = {<<"root">>, <<"root","dependencies">>}
Search == top' \in {{"root"}} \cup SUBSET Keys /\ UNCHANGED expanded
Toggle(p) == /\ Children(p) # <<>> /\ UNCHANGED top
             /\ expanded' = IF p \in expanded THEN expanded \ {p} ELSE expanded \cup {p}
Spec == Init /\ [][Search \/ (\E p \in Shown : Toggle(p))]_vars

TopLevel == {p \in Shown : Len(p) = 1} = {<<k>> : k \in top}
RootChildren == top = {"root"} =>
    (IF <<"root">> \in expanded THEN {<<"root","dependencies">>, <<"root","extensionUsages">>} \subseteq Shown
     ELSE Shown = {<<"root">>})
ParentFirst == \A j \in DOMAIN Rows : Len(Rows[j]) > 1 =>
    \E i \in 1..(j-1) : Rows[i] = SubSeq(Rows[j],1,Len(Rows[j])-1) /\ Rows[i] \in expanded
Branches == \A p \in Shown :
    LET direct == SelectSeq(Rows, LAMBDA q : Len(q) = Len(p)+1 /\ SubSeq(q,1,Len(p)) = p)
    IN [i \in DOMAIN direct |-> Last(direct[i])] = IF p \in expanded THEN Children(p) ELSE <<>>
SearchKeepsPaths == [][top' # top => UNCHANGED expanded]_vars
=============================================================================
