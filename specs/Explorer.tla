------------------------------- MODULE Explorer -------------------------------
\* Tree.svelte and PackageView.svelte share the session selection.
\* The package heading displays the selected path. Query text is not UI state.
\* Disclosure clicks preserve selection. External selection expands ancestors.
Packages == {"parent","child"}
Paths == Packages \cup {"directory"}
Parents(p) == CASE p = "child" -> {"directory","parent"}
                [] p = "parent" -> {"directory"}
                [] OTHER -> {}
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
Next == (\E p \in Paths : Toggle(p))
        \/ (\E p \in Packages : ChoosePackage(p) \/ Select("package",p) \/ Select("target",p))
        \/ Remount
Spec == Init /\ [][Next]_vars
KnownPaths == expanded \subseteq Paths
DirectoryIsNotSelected == selection[2] # "directory"
ChangedSelectionRevealsParent == [][selection' # selection => Parents(selection'[2]) \subseteq expanded']_vars
TargetOpensPackage == [][selection' # selection /\ selection'[1] = "target" => selection'[2] \in expanded']_vars
\* Remount can reveal the selected row without changing selection.
SelectionVisible == /\ Parents(selection[2]) \subseteq expanded
                    /\ (selection[1] = "target" => selection[2] \in expanded)
RemountRevealsSelection == [][Remount => SelectionVisible']_vars
=============================================================================
