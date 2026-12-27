------------------------------- MODULE Query -------------------------------
\* One outstanding call. Only a successful, still-current label reply
\* dispatches graph. cquery and aquery use a single call.
VARIABLES phase, flight, eligible, publication, graph
vars == <<phase, flight, eligible, publication, graph>>
Busy == flight # "none"
Init == /\ phase = "idle" /\ flight = "none" /\ eligible = FALSE
        /\ publication = "none" /\ graph = "none"
Run == /\ phase \in {"idle", "ready", "failed"}
       /\ phase' = "running" /\ flight' \in {"label", "single"} /\ eligible' = TRUE
       /\ publication' = "none" /\ graph' = "none"
Edit == /\ phase # "disposed"
        /\ phase' = IF phase \in {"running", "draining"} THEN "draining" ELSE "idle"
        /\ eligible' = FALSE /\ publication' = "none" /\ graph' = "none" /\ UNCHANGED flight
Publish == IF eligible THEN "current" ELSE "stale"
Labels == /\ phase = "running" /\ flight = "label"
          /\ publication' = Publish /\ flight' = "graph"
          /\ UNCHANGED <<phase, eligible, graph>>
Finish == /\ Busy /\ flight' = "none" /\ eligible' = FALSE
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
           /\ UNCHANGED <<flight, publication, graph>>
Quiet == /\ phase = "disposed" /\ ~Busy /\ UNCHANGED vars
Next == Run \/ Edit \/ Reply \/ Dispose \/ Quiet
Spec == Init /\ [][Next]_vars /\ WF_vars(Reply)
ClearFeedback == [][Edit \/ Run => publication' = "none" /\ graph' = "none"]_vars
NoStaleResult == publication # "stale" /\ (graph # "none" => publication = "current")
SlotMatchesTransport == phase # "disposed" =>
                          (phase \in {"running", "draining"}) = Busy
GraphKeepsLabels == [][Finish /\ flight = "graph" /\ phase = "running" =>
                         publication = "current" /\ UNCHANGED publication /\ graph' # "none"]_vars
GraphAfterLabels == [][flight # "graph" /\ flight' = "graph" =>
                         flight = "label" /\ eligible /\ publication' = "current"]_vars
EventuallyReleased == Busy ~> ~Busy
=============================================================================
