--------------------------- MODULE ModuleSelection --------------------------
\* Graph loads include the root and the set of keys with used repositories.
\* A detail reply belongs to the selection that started it. A selection change
\* invalidates the reply but leaves the in-flight request in its slot.
\* Extensions start collapsed. Native <details> toggles leave selection and lookups unchanged.
CONSTANT Keys
Reads == {"explanation", "repos"}
Empty == [t \in Reads |-> "none"]
VARIABLES phase, desired, graph, used, selected, requested, details, changed
view == <<desired, graph, used, selected>>
vars == <<phase, view, requested, details, changed>>
Resolve(k, nodes) == IF k \in nodes THEN k ELSE "none"

Init == /\ desired = "none" /\ graph = {} /\ used = {} /\ selected = "none"
        /\ phase = "idle" /\ requested = "none" /\ changed = FALSE
        /\ details = Empty
Select(k) == /\ phase # "disposed" /\ desired # k
             /\ desired' = k /\ selected' = Resolve(k, graph) /\ UNCHANGED <<phase, graph, used>>
             /\ details' = Empty /\ changed' = TRUE /\ UNCHANGED requested
\* The inspector is visible and Bazel is available. Explain and retries are explicit.
Read(kind) == /\ phase = "idle" /\ selected \in graph
              /\ IF kind = "repos" THEN selected \in used ELSE selected # "root"
              /\ phase' = kind /\ requested' = selected /\ changed' = FALSE
              /\ details' = [details EXCEPT ![kind] = "none"] /\ UNCHANGED view
NeedsRepos == phase = "idle" /\ selected \in used /\ details.repos = "none"
AutoRepos == NeedsRepos /\ Read("repos")
Retry == details.repos = "failed" /\ Read("repos")
Reply == /\ phase \in Reads /\ phase' = "idle"
         /\ IF changed THEN details' = details
            ELSE IF phase = "repos" THEN details' \in {[details EXCEPT !.repos = r] : r \in {requested, "failed"}}
            ELSE details' = [details EXCEPT !.explanation = requested]
         /\ requested' = "none" /\ UNCHANGED <<view, changed>>

Load == /\ phase = "idle" /\ phase' = "loading"
        /\ UNCHANGED <<view, requested, details, changed>>
Loaded == /\ phase = "loading" /\ phase' = "idle"
          /\ graph' \in {nodes \cup {"root"} : nodes \in SUBSET Keys} /\ used' \in SUBSET graph'
          /\ selected' = Resolve(desired, graph') /\ details' = Empty
          /\ UNCHANGED <<desired, requested, changed>>
LoadFailed == /\ phase = "loading" /\ phase' = "idle"
              /\ UNCHANGED <<view, requested, details, changed>>
Dispose == /\ phase # "disposed" /\ phase' = "disposed"
           /\ UNCHANGED <<view, requested, details, changed>>
Quiet == /\ phase = "disposed" /\ UNCHANGED vars
Next == (\E k \in Keys \cup {"root","none"} : Select(k))
        \/ Read("explanation") \/ AutoRepos \/ Retry \/ Reply \/ Load \/ Loaded \/ LoadFailed \/ Dispose \/ Quiet
Spec == Init /\ [][Next]_vars /\ WF_vars(AutoRepos)
LookupProgress == NeedsRepos ~> ~NeedsRepos

SelectionMatchesView == selected = Resolve(desired, graph)
DetailsOwned == \A t \in Reads : details[t] # "none" => details[t] \in {selected,"failed"} /\ ~changed
Eligible == /\ details.explanation # "root"
            /\ (details.repos # "none" => selected \in used /\ phase # "repos")
            /\ (phase = "explanation" => requested \in Keys)
            /\ (phase = "repos" => requested \in used)
KeepGraphOnFailure == [][LoadFailed => UNCHANGED <<graph, used, selected, details>>]_vars
SlotHeld == [][(phase \in Reads /\ phase' \notin {"idle","disposed"}) =>
               UNCHANGED <<phase, requested>>]_vars
=============================================================================
