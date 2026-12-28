--------------------------- MODULE ModuleSelection --------------------------
\* Graph loads include the root and the set of keys with used repositories.
\* A repository reply belongs to the selection that started it. A selection change
\* invalidates the reply but leaves the in-flight request in its slot.
\* The view keeps only the owner of the open repository pane in this model.
\* OpenRepo represents a unique used_repos and show_repo.originalName match.
CONSTANT Keys
VARIABLES phase, desired, graph, used, selected, requested, repos, changed, repoOwner
view == <<desired, graph, used, selected>>
controller == <<phase, view, requested, repos, changed>>
vars == <<controller, repoOwner>>
Resolve(k, nodes) == IF k \in nodes THEN k ELSE "none"

Init == /\ desired = "none" /\ graph = {} /\ used = {} /\ selected = "none"
        /\ phase = "idle" /\ requested = "none" /\ changed = FALSE
        /\ repos = "none" /\ repoOwner = "none"
Select(k) == /\ phase # "disposed" /\ desired # k
             /\ desired' = k /\ selected' = Resolve(k, graph)
             /\ UNCHANGED <<phase, graph, used>>
             /\ repos' = "none" /\ repoOwner' = "none" /\ changed' = TRUE /\ UNCHANGED requested
OpenRepo == /\ phase # "disposed" /\ selected \in used /\ repos = selected
            /\ repoOwner' = selected /\ UNCHANGED controller
\* Close the pane, collapse its extension, or leave the Modules page.
CloseRepo == repoOwner # "none" /\ repoOwner' = "none" /\ UNCHANGED controller
\* The inspector is visible and Bazel is available. Lookups are automatic or retried.
Read == /\ phase = "idle" /\ selected \in used
        /\ phase' = "repos" /\ requested' = selected /\ changed' = FALSE
        /\ repos' = "none" /\ UNCHANGED <<view, repoOwner>>
NeedsRepos == phase = "idle" /\ selected \in used /\ repos = "none"
AutoRepos == NeedsRepos /\ Read
Retry == repos = "failed" /\ Read
Reply == /\ phase = "repos" /\ phase' = "idle"
         /\ IF changed THEN repos' = repos
            ELSE repos' \in {requested, "failed"}
         /\ requested' = "none" /\ UNCHANGED <<view, changed, repoOwner>>

Load == /\ phase = "idle" /\ phase' = "loading"
        /\ UNCHANGED <<view, requested, repos, changed, repoOwner>>
Loaded == /\ phase = "loading" /\ phase' = "idle"
          /\ graph' \in {nodes \cup {"root"} : nodes \in SUBSET Keys} /\ used' \in SUBSET graph'
          /\ selected' = Resolve(desired, graph') /\ repos' = "none" /\ repoOwner' = "none"
          /\ UNCHANGED <<desired, requested, changed>>
LoadFailed == /\ phase = "loading" /\ phase' = "idle"
              /\ UNCHANGED <<view, requested, repos, changed, repoOwner>>
Dispose == /\ phase # "disposed" /\ phase' = "disposed" /\ repoOwner' = "none"
           /\ UNCHANGED <<view, requested, repos, changed>>
Quiet == /\ phase = "disposed" /\ UNCHANGED vars
Next == (\E k \in Keys \cup {"root","none"} : Select(k))
        \/ OpenRepo \/ CloseRepo
        \/ AutoRepos \/ Retry \/ Reply \/ Load \/ Loaded \/ LoadFailed \/ Dispose \/ Quiet
Spec == Init /\ [][Next]_vars /\ WF_vars(AutoRepos)
LookupProgress == NeedsRepos ~> ~NeedsRepos

SelectionMatchesView == selected = Resolve(desired, graph)
RepoOwned == repoOwner # "none" => repoOwner = selected /\ repos = selected
PaneIndependent == [][(repoOwner' # repoOwner /\ selected' = selected /\ ~Loaded /\ ~Dispose)
                       => UNCHANGED controller]_vars
ReposOwned == repos # "none" => repos \in {selected, "failed"} /\ ~changed
Eligible == /\ (repos # "none" => selected \in used /\ phase # "repos")
            /\ (phase = "repos" => requested \in used)
KeepGraphOnFailure == [][LoadFailed => UNCHANGED <<graph, used, selected, repos>>]_vars
SlotHeld == [][(phase = "repos" /\ phase' \notin {"idle","disposed"}) =>
               UNCHANGED <<phase, requested>>]_vars
=============================================================================
