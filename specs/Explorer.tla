------------------------------- MODULE Explorer -------------------------------
\* Tree.svelte and PackageView.svelte share the session selection.
\* The package heading displays the selected path. Query text is not UI state.
\* Disclosure clicks preserve selection. External selection expands ancestors.
Packages == {"parent","child"}
Paths == Packages \cup {"directory"}
\* Root rules appear as leaves without a selectable root package row.
RuleParents == Packages \cup {"root"}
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
Reveal(k,p) == Parents(p) \cup (IF k = "target" /\ p \in Packages THEN {p} ELSE {})
Select(k,p) == selection' = <<k,p>> /\ expanded' = expanded \cup Reveal(k,p)
Remount == expanded' = Reveal(selection[1],selection[2]) /\ UNCHANGED selection
Next == (\E p \in Paths : Toggle(p))
        \/ (\E p \in Packages : ChoosePackage(p) \/ Select("package",p))
        \/ (\E p \in RuleParents : Select("target",p))
        \/ Remount
Spec == Init /\ [][Next]_vars
KnownPaths == expanded \subseteq Paths
OnlyPackagesSelected == selection[1] = "package" => selection[2] \in Packages
ChangedSelectionRevealsParent == [][selection' # selection => Parents(selection'[2]) \subseteq expanded']_vars
TargetOpensPackage == [][selection' # selection /\ selection'[1] = "target" /\ selection'[2] # "root" => selection'[2] \in expanded']_vars
\* Remount can reveal the selected row without changing selection.
SelectionVisible == Reveal(selection[1],selection[2]) \subseteq expanded
RemountRevealsSelection == [][Remount => SelectionVisible']_vars
=============================================================================
