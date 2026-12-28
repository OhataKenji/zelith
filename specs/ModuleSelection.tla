--------------------------- MODULE ModuleSelection --------------------------
\* Graph loads include the root and the set of keys with used repositories.
\* A detail reply belongs to the selection that started it. A selection change
\* invalidates the reply but leaves the in-flight request in its slot.
CONSTANT Keys
Tabs == {"dependencies", "extensions"}
Empty == [t \in Tabs |-> "none"]
VARIABLES phase, desired, graph, used, selected, tab, requested, details, changed
view == <<desired, graph, used, selected>>
vars == <<phase, view, tab, requested, details, changed>>
Resolve(k, nodes) == IF k \in nodes THEN k ELSE "none"

Init == /\ desired = "none" /\ graph = {} /\ used = {} /\ selected = "none"
        /\ phase = "idle" /\ requested = "none" /\ changed = FALSE
        /\ tab = "dependencies" /\ details = Empty
Select(k) == /\ phase # "disposed" /\ desired # k
             /\ desired' = k /\ selected' = Resolve(k, graph) /\ UNCHANGED <<phase, graph, used>>
             /\ tab' = "dependencies" /\ details' = Empty /\ changed' = TRUE /\ UNCHANGED requested
Switch == /\ phase # "disposed" /\ selected \in graph /\ tab' \in Tabs \ {tab}
          /\ UNCHANGED <<phase, view, requested, details, changed>>
\* Explain is explicit. The Module extensions tab runs show_repo only for nonempty used_repos.
Read == /\ phase = "idle" /\ selected \in graph
        /\ IF tab = "extensions" THEN selected \in used ELSE selected # "root"
        /\ phase' = tab /\ requested' = selected /\ changed' = FALSE
        /\ details' = [details EXCEPT ![tab] = "none"] /\ UNCHANGED <<view, tab>>
Reply == /\ phase \in Tabs /\ phase' = "idle"
         /\ details' = IF changed THEN details ELSE [details EXCEPT ![phase] = requested]
         /\ requested' = "none" /\ UNCHANGED <<view, tab, changed>>

Load == /\ phase = "idle" /\ phase' = "loading"
        /\ UNCHANGED <<view, tab, requested, details, changed>>
Loaded == /\ phase = "loading" /\ phase' = "idle"
          /\ graph' \in {nodes \cup {"root"} : nodes \in SUBSET Keys} /\ used' \in SUBSET graph'
          /\ selected' = Resolve(desired, graph') /\ details' = Empty
          /\ UNCHANGED <<desired, tab, requested, changed>>
LoadFailed == /\ phase = "loading" /\ phase' = "idle"
              /\ UNCHANGED <<view, tab, requested, details, changed>>
Dispose == /\ phase # "disposed" /\ phase' = "disposed"
           /\ UNCHANGED <<view, tab, requested, details, changed>>
Quiet == /\ phase = "disposed" /\ UNCHANGED vars
Next == (\E k \in Keys \cup {"root","none"} : Select(k))
        \/ Switch \/ Read \/ Reply \/ Load \/ Loaded \/ LoadFailed \/ Dispose \/ Quiet
Spec == Init /\ [][Next]_vars

SelectionMatchesView == selected = Resolve(desired, graph)
DetailsOwned == \A t \in Tabs : details[t] # "none" => details[t] = selected /\ ~changed
Eligible == /\ details.dependencies # "root"
            /\ details.extensions \in used \cup {"none"}
            /\ (phase = "dependencies" => requested \in Keys)
            /\ (phase = "extensions" => requested \in used)
KeepGraphOnFailure == [][LoadFailed => UNCHANGED <<graph, used, selected, details>>]_vars
SlotHeld == [][(phase \in Tabs /\ phase' \notin {"idle","disposed"}) =>
               UNCHANGED <<phase, requested>>]_vars
TabKeepsSelection == [][Switch => UNCHANGED <<selected, details>>]_vars
=============================================================================
