--------------------------- MODULE LocalPresentation ---------------------------
\* Independent presentation controls. ModulesView filters two module keys:
\* one direct and one transitive. A text term abstracts its matching set.
\* Viewed as a product with generic keyed expansion (TargetView's show-more
\* groups, WorkspaceView's show-all, or native disclosures), this checks
\* which events may reset siblings. Selection comes from the page controller.
Keys == {"direct","transitive"}
VARIABLES query, depth, selected, opened
vars == <<query,depth,selected,opened>>
Init == query = Keys /\ depth = "all" /\ selected \in Keys /\ opened = {}
Visible == {k \in query : depth = "all" \/ k = depth}
Search(q) == query' = q /\ UNCHANGED <<depth,selected,opened>>
ChooseDepth(d) == depth' = d /\ UNCHANGED <<query,selected,opened>>
Select(k) == selected' = k /\ UNCHANGED <<query,depth,opened>>
Toggle(k) == opened' = (IF k \in opened THEN opened \ {k} ELSE opened \cup {k})
             /\ UNCHANGED <<query,depth,selected>>
Remount == query' = Keys /\ depth' = "all" /\ opened' = {} /\ selected' \in Keys
Next == (\E q \in SUBSET Keys : Search(q)) \/ (\E d \in Keys \cup {"all"} : ChooseDepth(d))
        \/ (\E k \in Keys : Toggle(k) \/ Select(k)) \/ Remount
Spec == Init /\ [][Next]_vars
RowsMatchBoth == Visible \subseteq query /\ (depth # "all" => Visible \subseteq {depth})
FilterIsLocal == [][((\E q \in SUBSET Keys : Search(q)) \/ (\E d \in Keys \cup {"all"} : ChooseDepth(d))) =>
                     UNCHANGED <<selected,opened>>]_vars
OnlyOwnDisclosure == [][\A k \in Keys : Toggle(k) => (opened' \ {k}) = (opened \ {k})]_vars
RemountResetsControls == [][Remount => Visible' = Keys /\ opened' = {}]_vars
=============================================================================
