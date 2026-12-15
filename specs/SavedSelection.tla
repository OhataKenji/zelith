--------------------------- MODULE SavedSelection ---------------------------
EXTENDS Naturals

\* One uninterrupted saved selection, successful reads, matching notices.
\* Generations label delivered notices, not fields in the stored record.
\* A read can return the snapshot it saw at dispatch. An intervening
\* notice supersedes that reply even if it already contains newer data.
Versions == 1..3
None == 0
VARIABLES visible, published, displayed, inFlight, pending
vars == <<visible, published, displayed, inFlight, pending>>

Init ==
    /\ visible = TRUE
    /\ published = 1
    /\ displayed = None
    /\ inFlight = None
    /\ pending = TRUE

Notify ==
    /\ published + 1 \in Versions
    /\ published' = published + 1
    /\ pending' = TRUE
    /\ UNCHANGED <<visible, displayed, inFlight>>

Navigate ==
    /\ visible' = ~visible
    /\ UNCHANGED <<published, displayed, inFlight, pending>>

\* A single pending bit covers the initial read and any number of notices.
Start ==
    /\ visible /\ pending /\ inFlight = None
    /\ inFlight' = published
    /\ pending' = FALSE
    /\ UNCHANGED <<visible, published, displayed>>

Finish ==
    /\ inFlight # None
    /\ displayed' = IF pending THEN displayed ELSE inFlight
    /\ inFlight' = None
    /\ UNCHANGED <<visible, published, pending>>

Next == Notify \/ Navigate \/ Start \/ Finish
Spec == Init /\ [][Next]_vars /\ WF_vars(Start) /\ WF_vars(Finish)

\* Cached detail may remain visible during a refresh. Only a current
\* snapshot can replace it, including when the first read is superseded.
FreshCommit == [][displayed' # displayed =>
    displayed' = published /\ displayed' = inFlight]_vars

Dispatch == [][inFlight' # None /\ inFlight' # inFlight =>
    visible /\ inFlight = None /\ displayed # published]_vars

Convergence == \A v \in Versions :
    (<>[](visible /\ published = v)) => <>[](displayed = v)
=============================================================================
