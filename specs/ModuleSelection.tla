--------------------------- MODULE ModuleSelection --------------------------
\* Every selected module, including the root, triggers a repository lookup.
\* A repository reply belongs to the selection that started it. A selection change
\* invalidates the reply but leaves the in-flight request in its slot.
\* The view keeps only the owner and kind of the open detail pane in this model.
\* OpenExtension needs only a selected module; OpenRepo needs its loaded repositories.
CONSTANT Keys
VARIABLES phase, desired, graph, selected, requested, repos, changed, paneOwner, paneKind
view == <<desired, graph, selected>>
controller == <<phase, view, requested, repos, changed>>
vars == <<controller, paneOwner, paneKind>>
Resolve(k, nodes) == IF k \in nodes THEN k ELSE "none"

Init == /\ desired = "none" /\ graph = {} /\ selected = "none"
        /\ phase = "idle" /\ requested = "none" /\ changed = FALSE
        /\ repos = "none" /\ paneOwner = "none" /\ paneKind = "none"
Select(k) == /\ phase # "disposed" /\ desired # k
             /\ desired' = k /\ selected' = Resolve(k, graph)
             /\ UNCHANGED <<phase, graph>>
             /\ repos' = "none" /\ paneOwner' = "none" /\ paneKind' = "none"
             /\ changed' = TRUE /\ UNCHANGED requested
OpenExtension == /\ phase # "disposed" /\ selected \in graph
                /\ paneOwner' = selected /\ paneKind' = "extension"
                /\ UNCHANGED controller
OpenRepo == /\ phase # "disposed" /\ selected \in graph /\ repos = selected
          /\ paneOwner' = selected /\ paneKind' = "repo"
          /\ UNCHANGED controller
\* Close the pane or leave the Modules page.
ClosePane == paneOwner # "none" /\ paneOwner' = "none" /\ paneKind' = "none"
            /\ UNCHANGED controller
\* The inspector is visible and Bazel is available. Only retries require a click.
Read == /\ phase = "idle" /\ selected \in graph
        /\ phase' = "repos" /\ requested' = selected /\ changed' = FALSE
        /\ repos' = "none" /\ UNCHANGED <<view, paneOwner, paneKind>>
NeedsRepos == phase = "idle" /\ selected \in graph /\ repos = "none"
AutoRepos == NeedsRepos /\ Read
Retry == repos = "failed" /\ Read
Reply == /\ phase = "repos" /\ phase' = "idle"
         /\ IF changed THEN repos' = repos
            ELSE repos' \in {requested, "failed"}
         /\ requested' = "none" /\ UNCHANGED <<view, changed, paneOwner, paneKind>>

\* Explain and Retry share the slot. The view owns the result (ModuleTree).
Explain(k) == /\ phase = "idle" /\ k \in graph \cap Keys
              /\ phase' = "explain" /\ requested' = k
              /\ UNCHANGED <<view, repos, changed, paneOwner, paneKind>>
Explained == /\ phase = "explain" /\ phase' = "idle" /\ requested' = "none"
             /\ UNCHANGED <<view, repos, changed, paneOwner, paneKind>>

Load == /\ phase = "idle" /\ phase' = "loading"
        /\ UNCHANGED <<view, requested, repos, changed, paneOwner, paneKind>>
Loaded == /\ phase = "loading" /\ phase' = "idle"
          /\ graph' \in {nodes \cup {"root"} : nodes \in SUBSET Keys}
          /\ selected' = Resolve(desired, graph') /\ repos' = "none"
          /\ paneOwner' = "none" /\ paneKind' = "none"
          /\ UNCHANGED <<desired, requested, changed>>
LoadFailed == /\ phase = "loading" /\ phase' = "idle"
              /\ UNCHANGED <<view, requested, repos, changed, paneOwner, paneKind>>
Dispose == /\ phase # "disposed" /\ phase' = "disposed"
           /\ paneOwner' = "none" /\ paneKind' = "none"
           /\ UNCHANGED <<view, requested, repos, changed>>
Quiet == /\ phase = "disposed" /\ UNCHANGED vars
Next == (\E k \in Keys \cup {"root","none"} : Select(k))
        \/ (\E k \in Keys : Explain(k)) \/ Explained
        \/ OpenExtension \/ OpenRepo \/ ClosePane
        \/ AutoRepos \/ Retry \/ Reply \/ Load \/ Loaded \/ LoadFailed \/ Dispose \/ Quiet
Spec == Init /\ [][Next]_vars /\ WF_vars(AutoRepos)
LookupProgress == NeedsRepos ~> ~NeedsRepos

SelectionMatchesView == selected = Resolve(desired, graph)
PaneOwned == /\ paneOwner # "none" => paneOwner = selected
            /\ (paneKind = "repo" => repos = selected)
PaneIndependent == [][(paneOwner' # paneOwner \/ paneKind' # paneKind)
                       /\ selected' = selected /\ ~Loaded /\ ~Dispose
                       => UNCHANGED controller]_vars
ReposOwned == repos # "none" => repos \in {selected, "failed"} /\ ~changed
Eligible == /\ (repos # "none" => selected \in graph /\ phase # "repos")
            /\ (phase = "repos" => requested \in graph)
            /\ (phase = "explain" => requested \in graph \cap Keys)
ExplainKeepsGraph == [][Explained => UNCHANGED <<view, repos>>]_vars
KeepGraphOnFailure == [][LoadFailed => UNCHANGED <<graph, selected, repos>>]_vars
SlotHeld == [][(phase \in {"repos","explain"} /\ phase' \notin {"idle","disposed"}) =>
               UNCHANGED <<phase, requested>>]_vars
=============================================================================
