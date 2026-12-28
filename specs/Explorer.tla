------------------------------- MODULE Explorer -------------------------------
\* Tree.svelte, one two-level package tree. Selection is session-owned;
\* disclosure clicks do not change it. External selection expands ancestors.
Paths == {"parent","child"}
Parents(p) == IF p = "child" THEN {"parent"} ELSE {}
VARIABLES expanded, selection
vars == <<expanded,selection>>
Init == expanded = {} /\ selection = <<"none","none">>
Toggle(p) == expanded' = (IF p \in expanded THEN expanded \ {p} ELSE expanded \cup {p})
             /\ UNCHANGED selection
ChoosePackage(p) == IF selection = <<"package",p>> THEN Toggle(p)
                    ELSE selection' = <<"package",p>> /\ expanded' = expanded \cup {p} \cup Parents(p)
Select(k,p) == selection' = <<k,p>> /\ expanded' = expanded \cup Parents(p)
                \cup (IF k = "target" THEN {p} ELSE {})
Remount == expanded' = (CASE selection = <<"none","none">> -> {}
                            [] selection[1] = "target" -> Parents(selection[2]) \cup {selection[2]}
                            [] OTHER -> Parents(selection[2]))
           /\ UNCHANGED selection
Next == (\E p \in Paths : Toggle(p) \/ ChoosePackage(p) \/ Select("package",p) \/ Select("target",p))
        \/ Remount
Spec == Init /\ [][Next]_vars
KnownPaths == expanded \subseteq Paths
ChangedSelectionRevealsParent == [][selection' # selection => Parents(selection'[2]) \subseteq expanded']_vars
TargetOpensPackage == [][selection' # selection /\ selection'[1] = "target" => selection'[2] \in expanded']_vars
\* Remount can reveal the selected row without changing selection.
SelectionVisible == /\ Parents(selection[2]) \subseteq expanded
                    /\ (selection[1] = "target" => selection[2] \in expanded)
RemountRevealsSelection == [][Remount => SelectionVisible']_vars
=============================================================================
