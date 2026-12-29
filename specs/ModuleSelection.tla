--------------------------- MODULE ModuleSelection --------------------------
\* Every selection triggers show_repo. Dependencies also get Explain, even
\* when show_repo fails. A change of selection invalidates the pending reply
\* without releasing its slot, including when the same key is selected again.
\* A successful result is represented by its owner's key. Explain passes
\* Bazel's text through unchanged, so the model treats it as opaque.
CONSTANT Keys
Kinds == {"repos", "explanation"}
Empty == [k \in Kinds |-> "none"]
VARIABLES phase, desired, graph, selected, requested, results, changed, paneOwner, paneKind
view == <<desired, graph, selected>>
controller == <<phase, view, requested, results, changed>>
vars == <<controller, paneOwner, paneKind>>
Resolve(k, nodes) == IF k \in nodes THEN k ELSE "none"

Init == /\ desired = "none" /\ graph = {} /\ selected = "none"
        /\ phase = "idle" /\ requested = "none" /\ changed = FALSE
        /\ results = Empty /\ paneOwner = "none" /\ paneKind = "none"
Select(k) == /\ phase # "disposed" /\ desired # k
             /\ desired' = k /\ selected' = Resolve(k, graph)
             /\ UNCHANGED <<phase, graph>>
             /\ results' = Empty /\ paneOwner' = "none" /\ paneKind' = "none"
             /\ changed' = TRUE /\ UNCHANGED requested
OpenExtension == /\ phase # "disposed" /\ selected \in graph
                /\ paneOwner' = selected /\ paneKind' = "extension"
                /\ UNCHANGED controller
\* Each new pane starts fresh, even when another extension still holds the slot.
ShowExtension == /\ phase = "idle" /\ paneKind = "extension"
                 /\ phase' = "show_extension" /\ paneKind' = "pending"
                 /\ UNCHANGED <<view, requested, results, changed, paneOwner>>
ExtensionReply == /\ phase = "show_extension" /\ phase' = "idle"
                  /\ paneKind' = IF paneKind = "pending" THEN "settled" ELSE paneKind
                  /\ UNCHANGED <<view, requested, results, changed, paneOwner>>
OpenRepo == /\ phase # "disposed" /\ selected \in graph /\ results.repos = selected
          /\ paneOwner' = selected /\ paneKind' = "repo"
          /\ UNCHANGED controller
ClosePane == paneOwner # "none" /\ paneOwner' = "none" /\ paneKind' = "none"
            /\ UNCHANGED controller

\* The inspector is visible and Bazel is available. Only retries require a click.
Ready(k) == /\ phase = "idle" /\ selected \in graph
            /\ k = "repos" \/ (selected \in Keys /\ results.repos # "none")
Read(k) == /\ Ready(k) /\ phase' = k /\ requested' = selected /\ changed' = FALSE
           /\ results' = [results EXCEPT ![k] = "none"]
           /\ UNCHANGED <<view, paneOwner, paneKind>>
Auto == ShowExtension \/ (\E k \in Kinds : results[k] = "none" /\ Read(k))
Retry == \E k \in Kinds : results[k] = "failed" /\ Read(k)
Reply == /\ phase \in Kinds /\ phase' = "idle"
         /\ IF changed THEN results' = results
            ELSE \E r \in {requested, "failed"} : results' = [results EXCEPT ![phase] = r]
         /\ requested' = "none" /\ UNCHANGED <<view, changed, paneOwner, paneKind>>

Load == /\ phase = "idle" /\ phase' = "loading"
        /\ UNCHANGED <<view, requested, results, changed, paneOwner, paneKind>>
Loaded == /\ phase = "loading" /\ phase' = "idle"
          /\ graph' \in {nodes \cup {"root"} : nodes \in SUBSET Keys}
          /\ selected' = Resolve(desired, graph') /\ results' = Empty
          /\ paneOwner' = "none" /\ paneKind' = "none"
          /\ UNCHANGED <<desired, requested, changed>>
LoadFailed == /\ phase = "loading" /\ phase' = "idle"
              /\ UNCHANGED <<view, requested, results, changed, paneOwner, paneKind>>
Dispose == /\ phase # "disposed" /\ phase' = "disposed"
           /\ paneOwner' = "none" /\ paneKind' = "none"
           /\ UNCHANGED <<view, requested, results, changed>>
Quiet == /\ phase = "disposed" /\ UNCHANGED vars
Next == (\E k \in Keys \cup {"root","none"} : Select(k))
        \/ OpenExtension \/ OpenRepo \/ ClosePane
        \/ ExtensionReply \/ Auto \/ Retry \/ Reply \/ Load \/ Loaded \/ LoadFailed \/ Dispose \/ Quiet
Spec == Init /\ [][Next]_vars /\ WF_vars(Auto)
NeedsLookup == /\ phase = "idle" /\ selected \in graph
               /\ paneKind = "extension" \/ results.repos = "none" \/ (selected \in Keys /\ results.explanation = "none")
LookupProgress == NeedsLookup ~> ~NeedsLookup

SelectionMatchesView == selected = Resolve(desired, graph)
\* The module view owns a third pane only while a record is selected.
RecordPane == paneKind \in {"extension", "pending", "settled", "repo"}
PaneOwned == /\ RecordPane <=> (paneOwner # "none")
            /\ RecordPane => (phase # "disposed" /\ paneOwner = selected)
            /\ (paneKind = "pending" => phase = "show_extension")
            /\ (paneKind = "repo" => results.repos = selected)
PaneIndependent == [][(paneOwner' # paneOwner \/ paneKind' # paneKind)
                       /\ selected' = selected /\ ~Loaded /\ ~Dispose
                       /\ ~ShowExtension /\ ~ExtensionReply
                       => UNCHANGED controller]_vars
ResultsOwned == \A k \in Kinds : results[k] # "none" =>
    /\ results[k] \in {selected, "failed"} /\ ~changed /\ phase # k
    /\ selected \in graph /\ (k = "explanation" => selected \in Keys)
Eligible == /\ (phase \in Kinds => requested \in graph)
            /\ (phase = "explanation" => requested \in Keys /\ (changed \/ results.repos # "none"))
IndependentReads == [][\A k \in Kinds : (Read(k) \/ (phase = k /\ Reply)) =>
    UNCHANGED <<view, [j \in Kinds \ {k} |-> results[j]]>>]_vars
ExplainTextStable == [][results.explanation \in Keys /\ selected' = selected /\ ~Loaded
                        => UNCHANGED results.explanation]_vars
KeepGraphOnFailure == [][LoadFailed => UNCHANGED <<view, results>>]_vars
SlotHeld == [][(phase \in Kinds \cup {"show_extension"} /\ phase' \notin {"idle","disposed"}) =>
               UNCHANGED <<phase, requested>>]_vars
=============================================================================
