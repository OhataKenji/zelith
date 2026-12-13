----------------------- MODULE WorkspaceRegistration -----------------------
EXTENDS Naturals
CONSTANT MaxRevision
VARIABLES stage, input, saved, registry, last, revision, dto
vars == <<stage, input, saved, registry, last, revision, dto>>

\* Native registry (not the UI token/delivery protocol in Workspace.tla).
\* Two roots, a second spelling of a, normalized scopes and git origins.
\* The native commands are synchronous; Workspace.tla checks reordered replies.
Roots == {"a","b"}
Paths == Roots \cup {"aliasA"}
Canon(p) == IF p = "aliasA" THEN "a" ELSE p
Scopes == {"all","narrow"}
Origins == {"none","origin1","origin2"}
Inputs == [path : Paths, scope : Scopes]
Unavailable(reason) == [path |-> reason, scope |-> "none"]
Unused == Unavailable("missing")
RootStatus == {"same","missingMarker","redirected"}
Request(kind,req,root) ==
    [kind |-> kind, path |-> req.path, scope |-> req.scope, root |-> root]
Idle == Request("none",Unused,"same")
Empty == [p \in Roots |-> [scope |-> "none", origin |-> "none"]]
Keys == {p \in Roots : registry[p].scope # "none"}
Startup == {"restoreOK","restoreBlocked"}
Init == /\ stage \in Startup /\ input = Idle
        /\ saved \in Inputs \cup {Unused,Unavailable("invalid")}
        /\ registry = Empty /\ last = "none" /\ revision = 0
        /\ dto = [rev |-> 0, preferred |-> "none", rows |-> [p \in {} |-> p]]

Register(req,o) ==
    /\ registry' = [registry EXCEPT ![Canon(req.path)] = [scope |-> req.scope, origin |-> o]]
    /\ last' = Canon(req.path)
\* Readable, parseable preference (path-only is a valid default scope);
\* environment may still deny app-data, marker, canonicalization or UTF-8.
Restore ==
    /\ stage \in Startup /\ stage' = "ready"
    /\ IF saved \in Inputs /\ stage = "restoreOK" THEN \E o \in Origins : Register(saved,o)
       ELSE UNCHANGED <<registry,last>>
    /\ UNCHANGED <<input,saved,revision,dto>>

InvalidOpen == {Unavailable(r) : r \in {"scope","notDir","noMarker","unresolvable","nonUTF8"}}
Begin(kind,req,root) ==
    /\ stage = "ready" /\ (kind = "select" \/ revision < MaxRevision)
    /\ input' = Request(kind,req,root) /\ stage' = "validate"
    /\ UNCHANGED <<saved,registry,last,revision,dto>>
Invalid ==
    \/ (input.kind = "open" /\ input.scope = "none")
    \/ (input.kind # "open" /\ (input.path \notin Keys \/ input.root # "same"))
    \/ (input.kind = "scope" /\ input.scope \notin Scopes)
Apply ==
    /\ stage = "validate" /\ ~Invalid /\ UNCHANGED input
    /\ CASE input.kind = "open" ->
               /\ stage' = "save" /\ \E o \in Origins : Register(input,o)
         [] input.kind = "select" ->
               /\ stage' = "save" /\ last' = input.path /\ UNCHANGED registry
         [] input.kind = "scope" ->
               /\ stage' = IF input.path = last THEN "save" ELSE "reply"
               /\ registry' = [registry EXCEPT ![input.path].scope = input.scope]
               /\ UNCHANGED last
    /\ UNCHANGED <<saved,revision,dto>>
Reject == /\ stage = "validate" /\ Invalid /\ stage' = "ready" /\ input' = Idle
          /\ UNCHANGED <<saved,registry,last,revision,dto>>
\* A write is best-effort. Select replies without a snapshot.
Save == /\ stage = "save"
        /\ stage' = IF input.kind = "select" THEN "ready" ELSE "reply"
        /\ input' = IF input.kind = "select" THEN Idle ELSE input
        /\ saved' \in {saved, Unavailable("invalid"), [path |-> last, scope |-> registry[last].scope]}
        /\ UNCHANGED <<registry,last,revision,dto>>

\* state.rs CoreState::workspace_dtos and Core::dto: groups are numbered
\* by first distinct origin in path order; no origin yields no group.
NoGroup == 2
Group(p) == IF registry[p].origin = "none" THEN NoGroup
            ELSE IF p = "b" /\ "a" \in Keys THEN
                    IF registry["a"].origin \notin {"none",registry[p].origin} THEN 1 ELSE 0
                 ELSE 0
Snapshot == /\ stage \in {"reply","ready"} /\ revision < MaxRevision
            /\ revision' = revision + 1
            /\ dto' = [rev |-> revision', preferred |-> last,
                       rows |-> [p \in Keys |-> [scope |-> registry[p].scope, group |-> Group(p)]]]
            /\ stage' = "ready" /\ input' = Idle
            /\ UNCHANGED <<registry,last,saved>>
Next == Restore \/ (\E req \in Inputs \cup InvalidOpen : Begin("open",req,"same"))
        \/ (\E p \in Paths, root \in RootStatus : Begin("select",[path |-> p, scope |-> "none"],root))
        \/ (\E req \in Inputs \cup {[path |-> p, scope |-> "none"] : p \in Paths}, root \in RootStatus :
               Begin("scope",req,root))
        \/ Apply \/ Reject \/ Save \/ Snapshot \/ (stage = "ready" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

PreferredRegistered == last = "none" \/ last \in Keys
InvalidCannotPublish == [][stage = "validate" /\ Invalid =>
    UNCHANGED <<registry,last,saved,revision,dto>>]_vars
ChangedRootCannotPublish == [][stage = "validate" /\ input.kind \in {"select","scope"}
    /\ input.root \in {"missingMarker","redirected"} =>
    UNCHANGED <<registry,last,saved,revision,dto>>]_vars
CanonicalUpsert == [][Apply /\ input.kind = "open" =>
    /\ last' = Canon(input.path) /\ registry'[last'].scope = input.scope
    /\ \A p \in Roots \ {last'} : registry'[p] = registry[p]]_vars
SelectOnlyPreference == [][Apply /\ input.kind = "select" =>
    /\ last' = input.path /\ UNCHANGED <<registry,revision,dto>>]_vars
ScopeOnlyOwnEntry == [][Apply /\ input.kind = "scope" =>
    /\ registry' = [registry EXCEPT ![input.path].scope = input.scope]
    /\ UNCHANGED last
    /\ (stage' = "save") = (last = input.path)]_vars
RestoreOnlySaved == [][(stage \in Startup /\ stage' = "ready") =>
    (IF stage = "restoreOK" /\ saved \in Inputs
     THEN last' = Canon(saved.path) /\ registry'[last'].scope = saved.scope
     ELSE last' = "none" /\ registry' = Empty)]_vars
PreferenceCannotRollback == [][stage = "save" => UNCHANGED <<registry,last>>]_vars
SavedPair == [][saved' # saved /\ saved' \in Inputs =>
    stage = "save" /\ saved'.path = last /\ saved'.scope = registry[last].scope]_vars
SnapshotProjection == [][dto' # dto =>
    /\ revision' = revision + 1 /\ dto'.rev = revision' /\ dto'.preferred = last
    /\ DOMAIN dto'.rows = Keys
    /\ \A p \in Keys :
        /\ dto'.rows[p].scope = registry[p].scope
        /\ (dto'.rows[p].group = NoGroup) = (registry[p].origin = "none")
        /\ \A q \in Keys :
            (dto'.rows[p].group = dto'.rows[q].group) = (registry[p].origin = registry[q].origin)
    ]_vars
=============================================================================
