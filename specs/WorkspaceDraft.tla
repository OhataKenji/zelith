----------------------------- MODULE WorkspaceDraft -----------------------------
\* WorkspaceView reads a persisted (path, include) key. An identical
\* publication must not erase an edit. The input is disabled while saving;
\* a server publication can still reseed it independently of the save reply.
Scopes == {"A","B"}
Paths == {"left","right"}
VARIABLES path, saved, draft, phase, pending
vars == <<path,saved,draft,phase,pending>>
Init == path \in Paths /\ saved \in Scopes /\ draft = saved /\ phase = "idle" /\ pending = "none"
Edit(v) == phase # "saving" /\ draft' = v /\ UNCHANGED <<path,saved,phase,pending>>
Publish(p,s) == path' = p /\ saved' = s /\ UNCHANGED <<phase,pending>>
                /\ draft' = (IF p = path /\ s = saved THEN draft ELSE s)
Submit == phase # "saving" /\ draft # "blank" /\ phase' = "saving"
          /\ pending' = draft /\ UNCHANGED <<path,saved,draft>>
Finish(ok) == phase = "saving" /\ phase' = (IF ok THEN "idle" ELSE "failed")
              /\ pending' = "none" /\ UNCHANGED <<path,saved,draft>>
Next == (\E v \in Scopes \cup {"blank"} : Edit(v)) \/ (\E p \in Paths, s \in Scopes : Publish(p,s))
        \/ Submit \/ Finish(TRUE) \/ Finish(FALSE)
Spec == Init /\ [][Next]_vars
OwnsSave == (phase = "saving") = (pending \in Scopes)
StablePublication == [][Publish(path,saved) => UNCHANGED draft]_vars
ChangedKeyReseeds == [][<<path,saved>> # <<path',saved'>> => draft' = saved']_vars
ReplyPreservesInput == [][phase = "saving" /\ phase' # "saving" => draft' = draft]_vars
=============================================================================
