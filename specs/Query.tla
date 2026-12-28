------------------------------- MODULE Query -------------------------------
\* One outstanding call. Only a successful, still-current label reply
\* dispatches graph. cquery and aquery use a single call. Run opens the
\* ui.query span and Finish closes it, so the span stays open while
\* draining or disposed until the last reply settles.
VARIABLES phase, flight, eligible, publication, graph, spanOpen
vars == <<phase, flight, eligible, publication, graph, spanOpen>>
Busy == flight # "none"
Init == /\ phase = "idle" /\ flight = "none" /\ eligible = FALSE
        /\ publication = "none" /\ graph = "none" /\ spanOpen = FALSE
Run == /\ phase \in {"idle", "ready", "failed"}
       /\ phase' = "running" /\ flight' \in {"label", "single"} /\ eligible' = TRUE
       /\ publication' = "none" /\ graph' = "none" /\ spanOpen' = TRUE
Edit == /\ phase # "disposed"
        /\ phase' = IF phase \in {"running", "draining"} THEN "draining" ELSE "idle"
        /\ eligible' = FALSE /\ publication' = "none" /\ graph' = "none"
        /\ UNCHANGED <<flight, spanOpen>>
Publish == IF eligible THEN "current" ELSE "stale"
Labels == /\ phase = "running" /\ flight = "label"
          /\ publication' = Publish /\ flight' = "graph"
          /\ UNCHANGED <<phase, eligible, graph, spanOpen>>
Finish == /\ Busy /\ flight' = "none" /\ eligible' = FALSE /\ spanOpen' = FALSE
          /\ CASE phase # "running" ->
                    /\ phase' = IF phase = "disposed" THEN "disposed" ELSE "idle"
                    /\ UNCHANGED <<publication, graph>>
               [] flight = "graph" ->
                    /\ phase' = "ready" /\ UNCHANGED publication
                    /\ graph' \in {"result", "error"}
               [] OTHER ->
                    \* A label call ends here only on nonzero exit or IPC failure.
                    /\ phase' \in {"ready", "failed"} /\ publication' = Publish
                    /\ UNCHANGED graph
Reply == Labels \/ Finish
Dispose == /\ phase # "disposed" /\ phase' = "disposed" /\ eligible' = FALSE
           /\ UNCHANGED <<flight, publication, graph, spanOpen>>
Quiet == /\ phase = "disposed" /\ ~Busy /\ UNCHANGED vars
Next == Run \/ Edit \/ Reply \/ Dispose \/ Quiet
Spec == Init /\ [][Next]_vars /\ WF_vars(Reply)
ClearFeedback == [][Edit \/ Run => publication' = "none" /\ graph' = "none"]_vars
NoStaleResult == publication # "stale" /\ (graph # "none" => publication = "current")
SlotMatchesTransport == phase # "disposed" =>
                          (phase \in {"running", "draining"}) = Busy
SpanMatchesBusy == spanOpen = Busy
GraphKeepsLabels == [][Finish /\ flight = "graph" /\ phase = "running" =>
                         publication = "current" /\ UNCHANGED publication /\ graph' # "none"]_vars
GraphAfterLabels == [][flight # "graph" /\ flight' = "graph" =>
                         flight = "label" /\ eligible /\ publication' = "current"]_vars
EventuallyReleased == Busy ~> ~Busy
=============================================================================
