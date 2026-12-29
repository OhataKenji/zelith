--------------------------- MODULE TargetSnapshot --------------------------
\* session.ts fetchSnapshot/acceptSnapshot/updateTargetsForWorkspace. A label
\* represents a target/package. A workspace/scope replacement
\* invalidates all pending owners (including A -> B -> A). Pending replies
\* persist independently of their ability to change visible state.
CONSTANT Tokens
Labels == {"a","b"}
None == "none"
VARIABLES pending, owner, snapshot, selected, error, retired
vars == <<pending,owner,snapshot,selected,error,retired>>
Init == /\ pending = {} /\ owner = None /\ snapshot = {None} /\ selected = None
        /\ error = FALSE /\ retired = {}
Begin(t) ==
    /\ t \in Tokens \ pending /\ pending' = pending \cup {t} /\ owner' = t
    /\ retired' = pending /\ error' = FALSE /\ UNCHANGED <<snapshot,selected>>
Choose(i) == /\ i \in Labels /\ selected' = i
             /\ UNCHANGED <<pending,owner,snapshot,error,retired>>
Reset(workspaceChanged) ==
         /\ owner' = None /\ snapshot' = {None} /\ error' = FALSE
         /\ selected' = IF workspaceChanged THEN None ELSE selected
         /\ retired' = pending /\ UNCHANGED pending
Reply(t,data,err) ==
    /\ t \in pending /\ pending' = pending \ {t} /\ retired' = retired \ {t}
    /\ UNCHANGED selected
    /\ IF t = owner
       THEN /\ owner' = None /\ error' = err
            /\ snapshot' = IF data = {None} THEN snapshot ELSE data
       ELSE UNCHANGED <<owner,snapshot,error>>
Next == Reset(TRUE) \/ Reset(FALSE) \/ (\E i \in Labels : Choose(i)) \/
        (\E t \in Tokens : Begin(t) \/
           (\E d \in (SUBSET Labels) \cup {{None}}, e \in BOOLEAN : Reply(t,d,e)))
Spec == Init /\ [][Next]_vars
RefreshKeepsDestination == [][pending \ pending' # {} =>
                                UNCHANGED selected]_vars
\* An empty successful result is still a snapshot. A failed refresh keeps
\* the tree available and offers recovery in the main pane.
Notice == IF ~error THEN None
          ELSE IF snapshot = {None} THEN "alert" ELSE "warning"
\* AppView mounts NoticeDetails only on the recovery screen. The browser
\* owns the open state. Starting a retry removes the previous diagnostics.
ShowsDetails == error /\ snapshot = {None}
RetryClearsError == [][owner' \in pending' \ pending => ~error']_vars
Recovery == [][\A t \in pending :
    t = owner /\ Reply(t,{None},TRUE) =>
        /\ UNCHANGED snapshot
        /\ (ShowsDetails' <=> snapshot = {None})
        /\ Notice' = (IF snapshot = {None} THEN "alert" ELSE "warning")]_vars
CurrentPartialReply == [][\A t \in pending, data \in SUBSET Labels :
    (t = owner /\ Reply(t,data,TRUE)) => (snapshot' = data /\ error')]_vars
OnePublisher == pending \ retired = IF owner = None THEN {} ELSE {owner}
RetiredCannotPublish == [][retired \ retired' # {} => UNCHANGED <<snapshot,selected,error,owner>>]_vars
=============================================================================
