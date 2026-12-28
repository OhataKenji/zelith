--------------------------- MODULE ModuleSelection --------------------------
CONSTANT Keys
VARIABLES phase, desired, graph, selected, requested, explanation, changed
vars == <<phase, desired, graph, selected, requested, explanation, changed>>
Resolve(k, nodes) == IF k \in nodes THEN k ELSE "none"
Init == /\ desired = "none" /\ graph = {}
        /\ phase = "idle" /\ selected = "none" /\ requested = "none"
        /\ explanation = "none" /\ changed = FALSE
Select(k) == /\ phase # "disposed" /\ desired # k
             /\ desired' = k /\ selected' = Resolve(k, graph) /\ UNCHANGED graph
             /\ phase' = IF phase = "explaining" THEN "draining" ELSE phase
             /\ explanation' = "none" /\ changed' = TRUE /\ UNCHANGED requested
Explain == /\ phase = "idle" /\ selected \in Keys /\ phase' = "explaining"
           /\ requested' = selected /\ explanation' = "none" /\ changed' = FALSE
           /\ UNCHANGED <<desired, graph, selected>>
Reply == /\ phase \in {"explaining","draining"} /\ phase' = "idle"
         /\ explanation' = IF phase = "explaining" THEN requested ELSE "none"
         /\ UNCHANGED <<desired, graph, selected, requested, changed>>
Load == /\ phase = "idle" /\ phase' = "loading"
        /\ UNCHANGED <<desired, graph, selected, requested, explanation, changed>>
Loaded == /\ phase = "loading" /\ phase' = "idle"
          /\ graph' \in {nodes \cup {"root"} : nodes \in SUBSET Keys}
          /\ selected' = Resolve(desired, graph') /\ explanation' = "none"
          /\ UNCHANGED <<desired, requested, changed>>
LoadFailed == /\ phase = "loading" /\ phase' = "idle"
              /\ UNCHANGED <<desired, graph, selected, requested, explanation, changed>>
Dispose == /\ phase # "disposed" /\ phase' = "disposed"
           /\ UNCHANGED <<desired, graph, selected, requested, explanation, changed>>
Quiet == /\ phase = "disposed" /\ UNCHANGED vars
Next == (\E k \in Keys \cup {"root","none"} : Select(k))
        \/ Explain \/ Reply \/ Load \/ Loaded \/ LoadFailed \/ Dispose \/ Quiet
Spec == Init /\ [][Next]_vars
KeepGraphOnFailure == [][LoadFailed => UNCHANGED <<graph, selected, explanation>>]_vars
SelectionMatchesView == selected = Resolve(desired, graph)
ExplanationOwned == explanation # "none" => explanation = selected /\ ~changed
SlotHeld == [][phase = "draining" /\ phase' # "disposed" => phase' \in {"idle","draining"}]_vars
=============================================================================
