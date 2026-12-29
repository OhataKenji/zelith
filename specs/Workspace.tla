------------------------------ MODULE Workspace ----------------------------
EXTENDS Naturals
CONSTANT Paths, Requests, MaxRevision
VARIABLES calls, latest, revision, workspace, live
vars == <<calls, latest, revision, workspace, live>>
Init == /\ calls = {} /\ latest = "none" /\ revision = 0
        /\ workspace = "none" /\ live = TRUE
\* The latest token is retained on failure: saved preferences never regain
\* ownership after an explicit open. Do not recycle a live token.
Open(t) == /\ live /\ t \notin calls /\ t # latest
           /\ calls' = calls \cup {t} /\ latest' = t
           /\ UNCHANGED <<revision, workspace, live>>
Restore(r,p) == IF r > revision /\ latest = "none" /\ workspace = "none"
                THEN p ELSE workspace
Push(r,p) == /\ live /\ revision' = IF r > revision THEN r ELSE revision
             /\ workspace' = Restore(r,p) /\ UNCHANGED <<calls, latest, live>>
Reply(t,r,p) == /\ t \in calls /\ calls' = calls \ {t}
                /\ revision' = IF live /\ r > revision THEN r ELSE revision
                /\ workspace' = IF live /\ latest = t THEN p ELSE workspace
                /\ UNCHANGED <<latest, live>>
Reject(t) == /\ t \in calls /\ calls' = calls \ {t}
             /\ UNCHANGED <<latest, workspace, revision, live>>
\* Navigation checks the stacks. A successful move retires even a same-path open.
Travel == /\ live /\ workspace \in Paths
          /\ latest' = "none" /\ workspace' \in Paths
          /\ UNCHANGED <<calls, revision, live>>
Dispose == /\ live /\ live' = FALSE /\ UNCHANGED <<calls, latest, workspace, revision>>
Quiet == /\ ~live /\ calls = {} /\ UNCHANGED vars
Next == (\E t \in Requests : Open(t) \/ Reject(t))
        \/ (\E p \in Paths, r \in 1..MaxRevision :
               Push(r,p) \/ (\E t \in Requests : Reply(t,r,p)))
        \/ Travel
        \/ Dispose \/ Quiet
Spec == Init /\ [][Next]_vars
MonotoneSnapshot == [][revision' >= revision]_vars
NoRestoreAfterOpen == [][latest # "none" /\ calls' = calls /\ ~Travel => workspace' = workspace]_vars
TravelRetiresOpen == [][Travel => latest' \notin calls' /\ UNCHANGED <<calls, revision>>]_vars
Frozen == [][~live => UNCHANGED <<revision, workspace>>]_vars
\* The request token owns selection independently of the snapshot revision.
LatestSelects == [][\A t \in Requests, r \in 1..MaxRevision, p \in Paths :
    Reply(t,r,p) => IF live /\ latest = t THEN workspace' = p ELSE UNCHANGED workspace]_vars
=============================================================================
