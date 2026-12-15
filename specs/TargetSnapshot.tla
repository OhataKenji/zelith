--------------------------- MODULE TargetSnapshot --------------------------
\* session.ts fetchSnapshot/acceptSnapshot/reconcileWorkspaces. A label
\* represents any retained target/package. A scope change or eviction
\* invalidates pending owners. Switching between residents preserves them. Pending replies
\* persist independently of their ability to change visible state.
CONSTANT Tokens
Labels == {"a","b"}
None == "none"
VARIABLES pending, owner, snapshot, selected, error, retired
vars == <<pending,owner,snapshot,selected,error,retired>>
Init == /\ pending = {} /\ owner = None /\ snapshot = {} /\ selected = None
        /\ error = FALSE /\ retired = {}
Begin(t) ==
    /\ t \in Tokens \ pending /\ pending' = pending \cup {t} /\ owner' = t
    /\ retired' = pending /\ error' = FALSE /\ UNCHANGED <<snapshot,selected>>
Choose(i) == /\ i \in snapshot \cup {None} /\ selected' = i
             /\ UNCHANGED <<pending,owner,snapshot,error,retired>>
Reset == /\ owner' = None /\ snapshot' = {} /\ selected' = None /\ error' = FALSE
         /\ retired' = pending /\ UNCHANGED pending
Reply(t,data,err) ==
    /\ t \in pending /\ pending' = pending \ {t} /\ retired' = retired \ {t}
    /\ IF t = owner
       THEN /\ owner' = None /\ error' = err
            /\ IF data = {None} THEN UNCHANGED <<snapshot,selected>>
               ELSE /\ snapshot' = data
                    /\ selected' = IF selected \in data THEN selected ELSE None
       ELSE UNCHANGED <<owner,snapshot,selected,error>>
Next == Reset \/ (\E i \in Labels \cup {None} : Choose(i)) \/
        (\E t \in Tokens : Begin(t) \/
           (\E d \in (SUBSET Labels) \cup {{None}}, e \in BOOLEAN : Reply(t,d,e)))
Spec == Init /\ [][Next]_vars
SelectionPresent == selected = None \/ selected \in snapshot
OnePublisher == pending \ retired = IF owner = None THEN {} ELSE {owner}
RetiredCannotPublish == [][retired \ retired' # {} => UNCHANGED <<snapshot,selected,error,owner>>]_vars
=============================================================================
