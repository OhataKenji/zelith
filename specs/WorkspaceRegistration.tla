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
\* One synchronous command. Disk failure may retain an older preference
\* or corrupt the file, but cannot roll back the in-memory update.
Apply ==
    /\ stage = "validate" /\ ~Invalid
    /\ CASE input.kind = "open" -> \E o \in Origins : Register(input,o)
         [] input.kind = "select" -> last' = input.path /\ UNCHANGED registry
         [] input.kind = "scope" ->
               /\ registry' = [registry EXCEPT ![input.path].scope = input.scope]
               /\ UNCHANGED last
    /\ IF input.kind # "scope" \/ input.path = last
       THEN saved' \in {saved, Unavailable("invalid"), [path |-> last', scope |-> registry'[last'].scope]}
       ELSE UNCHANGED saved
    /\ stage' = IF input.kind = "select" THEN "ready" ELSE "reply"
    /\ input' = Idle /\ UNCHANGED <<revision,dto>>
Reject == /\ stage = "validate" /\ Invalid /\ stage' = "ready" /\ input' = Idle
          /\ UNCHANGED <<saved,registry,last,revision,dto>>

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
        \/ Apply \/ Reject \/ Snapshot \/ (stage = "ready" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

PreferredRegistered == last = "none" \/ last \in Keys
\* Even with best-effort I/O, saving a changed preferred scope must
\* offer a successful write. Preserving the old file alone is insufficient.
CanPersistScope == stage = "validate" /\ ~Invalid /\ input.kind = "scope" /\ input.path = last =>
    ENABLED (Apply /\ saved' = [path |-> last, scope |-> input.scope])
InvalidCannotPublish == [][stage = "validate" /\ Invalid =>
    UNCHANGED <<registry,last,saved,revision,dto>>]_vars
ChangedRootCannotPublish == [][stage = "validate" /\ input.kind \in {"select","scope"}
    /\ input.root \in {"missingMarker","redirected"} =>
    UNCHANGED <<registry,last,saved,revision,dto>>]_vars
Accepted == stage = "validate" /\ ~Invalid /\ stage' # stage
CanonicalUpsert == [][Accepted /\ input.kind = "open" =>
    /\ last' = Canon(input.path) /\ registry'[last'].scope = input.scope
    /\ \A p \in Roots \ {last'} : registry'[p] = registry[p]]_vars
SelectOnlyPreference == [][Accepted /\ input.kind = "select" =>
    /\ last' = input.path /\ stage' = "ready" /\ UNCHANGED <<registry,revision,dto>>]_vars
ScopeOnlyOwnEntry == [][Accepted /\ input.kind = "scope" =>
    /\ registry'[input.path].scope = input.scope
    /\ \A p \in Roots : registry'[p].origin = registry[p].origin
    /\ \A p \in Roots \ {input.path} : registry'[p] = registry[p]
    /\ UNCHANGED last
    /\ (input.path # last => UNCHANGED saved)]_vars
RestoreOnlySaved == [][(stage \in Startup /\ stage' = "ready") =>
    (IF stage = "restoreOK" /\ saved \in Inputs
     THEN last' = Canon(saved.path) /\ registry'[last'].scope = saved.scope
     ELSE last' = "none" /\ registry' = Empty)]_vars
DataReply == [][Accepted /\ input.kind \in {"open","scope"} => stage' = "reply"]_vars
SavedPair == [][saved' # saved /\ saved' \in Inputs =>
    Accepted /\ saved'.path = last' /\ saved'.scope = registry'[last'].scope]_vars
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
