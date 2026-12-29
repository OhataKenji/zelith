------------------------------ MODULE GraphDisplay ------------------------------
EXTENDS Naturals
\* QueryView owns the object URL produced by the accepted GraphRenderer job.
\* Dot replacement/disappearance and unmount clean up the previous effect.
\* Zoom is quarter-steps: 4 represents 100%. Zoom persists on close and
\* resets on open. Callback ownership for superseded jobs is in GraphRenderer.
CONSTANT Jobs
VARIABLES owner, issued, allocated, revoked, phase, modal, zoom
vars == <<owner,issued,allocated,revoked,phase,modal,zoom>>
Init == owner = "none" /\ issued = {} /\ allocated = {} /\ revoked = {}
        /\ phase = "idle" /\ modal = FALSE /\ zoom = 4
Cleanup == revoked' = (IF phase = "ready" THEN revoked \cup {owner} ELSE revoked)
           /\ modal' = FALSE /\ UNCHANGED <<allocated,zoom>>
NewDot(j) == j \notin issued /\ owner' = j /\ issued' = issued \cup {j}
             /\ phase' = "layout" /\ Cleanup
Drop == phase # "idle" /\ phase' = "idle" /\ owner' = "none" /\ UNCHANGED issued /\ Cleanup
Render(ok) == phase = "layout" /\ phase' = (IF ok THEN "ready" ELSE "failed")
              /\ allocated' = (IF ok THEN allocated \cup {owner} ELSE allocated)
              /\ UNCHANGED <<owner,issued,revoked,modal,zoom>>
\* Returning to Graph retries the failed layout for the same DOT result.
Retry == phase = "failed" /\ phase' = "layout"
         /\ UNCHANGED <<owner,issued,allocated,revoked,modal,zoom>>
Open == phase = "ready" /\ ~modal /\ modal' = TRUE /\ zoom' = 4
        /\ UNCHANGED <<owner,issued,allocated,revoked,phase>>
Close == modal /\ modal' = FALSE /\ UNCHANGED <<owner,issued,allocated,revoked,phase,zoom>>
Zoom == modal /\ zoom' \in {4,zoom+1,zoom-1} \cap (1..16)
        /\ UNCHANGED <<owner,issued,allocated,revoked,phase,modal>>
Next == (\E j \in Jobs : NewDot(j)) \/ Drop \/ Render(TRUE) \/ Render(FALSE) \/ Retry \/ Open \/ Close \/ Zoom
        \/ (phase = "idle" /\ issued = Jobs /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
OwnedUrl == allocated \ revoked = (IF phase = "ready" THEN {owner} ELSE {})
ModalHasImage == (modal => phase = "ready") /\ zoom \in 1..16
CanRetrySameDot ==
    phase = "failed" => ENABLED (Next /\ phase' = "layout" /\ UNCHANGED <<owner, issued>>)
FailedLayoutKeepsDot ==
    [][(phase = "layout" /\ phase' = "failed") =>
       /\ UNCHANGED <<owner,issued,allocated,revoked>>
       /\ ~modal']_vars
ReopenResetsZoom == [][~modal /\ modal' => zoom' = 4]_vars
=============================================================================
