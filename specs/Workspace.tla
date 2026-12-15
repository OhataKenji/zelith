------------------------------ MODULE Workspace ----------------------------
EXTENDS Naturals
CONSTANT Paths, Requests, MaxRevision
VARIABLES calls, latest, revision, workspace, live
vars == <<calls, latest, revision, workspace, live>>
Init == /\ calls = {} /\ latest = "none" /\ revision = 0
        /\ workspace = "none" /\ live = TRUE
\* Only open and switch own selection. A scope save publishes data, not a pick.
\* Keep the latest pick token after failure so restore cannot regain ownership.
Kinds == {"open", "select", "scope"}
Send(t,k,p) == /\ live /\ t \notin {c.token : c \in calls} /\ t # latest
               /\ (k = "scope" => workspace # "none")
               /\ calls' = calls \cup {[token |-> t, kind |-> k, path |-> p]}
               /\ latest' = IF k = "scope" THEN latest ELSE t
               /\ UNCHANGED <<revision, workspace, live>>
Restore(r,p) == IF r > revision /\ latest = "none" /\ workspace = "none"
                THEN p ELSE workspace
Push(r,p) == /\ live /\ revision' = IF r > revision THEN r ELSE revision
             /\ workspace' = Restore(r,p) /\ UNCHANGED <<calls, latest, live>>
Reply(c,r) == /\ calls' = calls \ {c}
              /\ revision' = IF live /\ c.kind # "select" /\ r > revision THEN r ELSE revision
              /\ workspace' = IF live /\ c.kind # "scope" /\ latest = c.token
                                 THEN c.path ELSE workspace
              /\ UNCHANGED <<latest, live>>
Reject(c) == /\ calls' = calls \ {c}
             /\ UNCHANGED <<latest, workspace, revision, live>>
Dispose == /\ live /\ live' = FALSE /\ UNCHANGED <<calls, latest, workspace, revision>>
Quiet == /\ ~live /\ calls = {} /\ UNCHANGED vars
Next == (\E t \in Requests, k \in Kinds, p \in Paths : Send(t,k,p))
        \/ (\E c \in calls : Reject(c) \/ (\E r \in 1..MaxRevision : Reply(c,r)))
        \/ (\E p \in Paths, r \in 1..MaxRevision : Push(r,p))
        \/ Dispose \/ Quiet
Spec == Init /\ [][Next]_vars
LatestSelects == [][\A c \in calls, r \in 1..MaxRevision :
    c.kind # "scope" /\ Reply(c,r) =>
        IF live /\ c.token = latest THEN workspace' = c.path ELSE UNCHANGED workspace]_vars
MonotoneSnapshot == [][revision' >= revision]_vars
NoRestoreAfterPick == [][latest # "none" =>
    /\ latest' # "none"
    /\ (calls' = calls => UNCHANGED workspace)]_vars
ScopeCannotPick == [][((\E t \in Requests, p \in Paths : Send(t,"scope",p)) \/
                     (\E c \in calls, r \in 1..MaxRevision :
                        c.kind = "scope" /\ Reply(c,r))) => UNCHANGED <<latest, workspace>>]_vars
SelectHasNoSnapshot == [][(\E c \in calls, r \in 1..MaxRevision :
                          c.kind = "select" /\ Reply(c,r)) => UNCHANGED revision]_vars
NewerSnapshotPublishes == [][\A c \in calls, r \in 1..MaxRevision :
    c.kind # "select" /\ Reply(c,r) /\ live /\ r > revision => revision' = r]_vars
Frozen == [][~live => UNCHANGED <<revision, workspace>>]_vars
=============================================================================
