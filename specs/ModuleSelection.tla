--------------------------- MODULE ModuleSelection --------------------------
\* Graph loads include the root and the set of keys with used repositories.
\* A detail reply belongs to the selection that started it. A selection change
\* invalidates the reply but leaves the in-flight request in its slot.
\* The view keeps only the owner of the open repository pane in this model.
\* OpenRepo represents a unique used_repos and show_repo.originalName match.
CONSTANT Keys
Reads == {"explanation", "repos"}
Empty == [t \in Reads |-> "none"]
VARIABLES phase, desired, graph, used, selected, requested, details, changed, repoOwner
view == <<desired, graph, used, selected>>
controller == <<phase, view, requested, details, changed>>
vars == <<controller, repoOwner>>
Resolve(k, nodes) == IF k \in nodes THEN k ELSE "none"

Init == /\ desired = "none" /\ graph = {} /\ used = {} /\ selected = "none"
        /\ phase = "idle" /\ requested = "none" /\ changed = FALSE
        /\ details = Empty /\ repoOwner = "none"
Select(k) == /\ phase # "disposed" /\ desired # k
             /\ desired' = k /\ selected' = Resolve(k, graph) /\ UNCHANGED <<phase, graph, used>>
             /\ details' = Empty /\ repoOwner' = "none" /\ changed' = TRUE /\ UNCHANGED requested
OpenRepo == /\ phase # "disposed" /\ selected \in used /\ details.repos = selected
            /\ repoOwner' = selected /\ UNCHANGED controller
\* Close the pane, collapse its extension, or leave the Modules page.
CloseRepo == repoOwner # "none" /\ repoOwner' = "none" /\ UNCHANGED controller
\* The inspector is visible and Bazel is available. Explain and retries are explicit.
Read(kind) == /\ phase = "idle" /\ selected \in graph
              /\ IF kind = "repos" THEN selected \in used ELSE selected # "root"
              /\ phase' = kind /\ requested' = selected /\ changed' = FALSE
              /\ details' = [details EXCEPT ![kind] = "none"] /\ UNCHANGED <<view, repoOwner>>
NeedsRepos == phase = "idle" /\ selected \in used /\ details.repos = "none"
AutoRepos == NeedsRepos /\ Read("repos")
Retry == details.repos = "failed" /\ Read("repos")
Reply == /\ phase \in Reads /\ phase' = "idle"
         /\ IF changed THEN details' = details
            ELSE details' \in {[details EXCEPT ![phase] = r] : r \in {requested, "failed"}}
         /\ requested' = "none" /\ UNCHANGED <<view, changed, repoOwner>>

Load == /\ phase = "idle" /\ phase' = "loading"
        /\ UNCHANGED <<view, requested, details, changed, repoOwner>>
Loaded == /\ phase = "loading" /\ phase' = "idle"
          /\ graph' \in {nodes \cup {"root"} : nodes \in SUBSET Keys} /\ used' \in SUBSET graph'
          /\ selected' = Resolve(desired, graph') /\ details' = Empty /\ repoOwner' = "none"
          /\ UNCHANGED <<desired, requested, changed>>
LoadFailed == /\ phase = "loading" /\ phase' = "idle"
              /\ UNCHANGED <<view, requested, details, changed, repoOwner>>
Dispose == /\ phase # "disposed" /\ phase' = "disposed" /\ repoOwner' = "none"
           /\ UNCHANGED <<view, requested, details, changed>>
Quiet == /\ phase = "disposed" /\ UNCHANGED vars
Next == (\E k \in Keys \cup {"root","none"} : Select(k))
        \/ OpenRepo \/ CloseRepo
        \/ Read("explanation") \/ AutoRepos \/ Retry \/ Reply \/ Load \/ Loaded \/ LoadFailed \/ Dispose \/ Quiet
Spec == Init /\ [][Next]_vars /\ WF_vars(AutoRepos)
LookupProgress == NeedsRepos ~> ~NeedsRepos

SelectionMatchesView == selected = Resolve(desired, graph)
RepoOwned == repoOwner # "none" => repoOwner = selected /\ details.repos = selected
PaneIndependent == [][(repoOwner' # repoOwner /\ selected' = selected /\ ~Loaded /\ ~Dispose)
                       => UNCHANGED controller]_vars
DetailsOwned == \A t \in Reads : details[t] # "none" => details[t] \in {selected,"failed"} /\ ~changed
Eligible == /\ (details.explanation # "none" => selected \in Keys /\ phase # "explanation")
            /\ (details.repos # "none" => selected \in used /\ phase # "repos")
            /\ (phase = "explanation" => requested \in Keys)
            /\ (phase = "repos" => requested \in used)
KeepGraphOnFailure == [][LoadFailed => UNCHANGED <<graph, used, selected, details>>]_vars
SlotHeld == [][(phase \in Reads /\ phase' \notin {"idle","disposed"}) =>
               UNCHANGED <<phase, requested>>]_vars
=============================================================================
