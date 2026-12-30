---- MODULE RepositoryScope ----
\* SQLite assigns a stable id per canonical path. One observation represents a
\* row's visibility at SELECT time, independently of subsequent regrouping.
CONSTANT Paths, Repos, None
VARIABLES registry, observed, owner, complete, read
vars == <<registry, observed, owner, complete, read>>
SealedArtifacts == {"profile", "executionLog"}
ByInvocation == {"events", "testLog", "profile", "comparison"}
\* Daily analytics, period metrics, History and pins share the repository predicate.
Repository == {"record", "recent", "palette", "repository", "metrics", "executionLog"}
Queries == Repository \cup ByInvocation \cup {"*"} \cup Paths
Init == /\ registry = [p \in Paths |-> None] /\ observed = {}
        /\ owner = None /\ complete = FALSE /\ read = [path |-> None, query |-> "idle", result |-> FALSE]
Register(p, repo) ==
    /\ observed' = observed \cup {p} /\ registry' = [registry EXCEPT ![p] = repo]
    /\ UNCHANGED <<owner, complete, read>>
Attribute(p) == /\ owner = None /\ p \in observed /\ owner' = p
                /\ UNCHANGED <<registry, observed, complete, read>>
Seal == /\ ~complete /\ complete' = TRUE /\ UNCHANGED <<registry, observed, owner, read>>
Visible(p) ==
    IF p \notin observed \/ owner = None THEN FALSE
    ELSE owner = p \/ (registry[p] # None /\ registry[p] = registry[owner])
Select(p, q) == /\ read' = [path |-> IF q \in ByInvocation THEN owner ELSE p, query |-> q,
                            result |-> p \in observed /\ owner \in observed /\
                                (CASE q \in Repository -> Visible(p)
                                   [] q \in ByInvocation -> TRUE
                                   [] OTHER -> q \in {"*", owner}) /\
                                (q \notin SealedArtifacts \/ complete)]
                /\ UNCHANGED <<registry, observed, owner, complete>>
\* The Invocations filter reads the workspace table without joining invocation.
ListWorkspaces(p) ==
    /\ read' = [path |-> p, query |-> "workspaces", result |-> {w \in observed : p \in observed}]
    /\ UNCHANGED <<registry, observed, owner, complete>>
Next == \/ \E p \in Paths : ListWorkspaces(p)
        \/ \E p \in Paths, r \in Repos \cup {None} : Register(p, r)
        \/ \E p \in Paths : Attribute(p)
        \/ Seal
        \/ \E p \in Paths, q \in Queries : Select(p, q)
Spec == Init /\ [][Next]_vars
TypeOK == /\ registry \in [Paths -> Repos \cup {None}] /\ observed \subseteq Paths
          /\ owner \in observed \cup {None} /\ complete \in BOOLEAN
          /\ read \in [path : Paths \cup {None}, query : Queries \cup {"idle"}, result : BOOLEAN]
                     \cup [path : Paths, query : {"workspaces"}, result : SUBSET Paths]
WorkspaceChoices ==
    [][\A p \in Paths : ListWorkspaces(p) =>
        read'.result = (IF p \in observed THEN observed ELSE {})]_vars
\* Check each SELECT against the registry at that step, including a
\* selection that returns exactly the same result as the previous one.
ReadContract ==
    [][\A p \in Paths, q \in Queries : Select(p,q) =>
        /\ (read'.result => p \in observed /\ owner \in observed)
        /\ (read'.result /\ q \in SealedArtifacts => complete)
        /\ (q \in Repository /\ owner \in Paths /\ p # owner /\ read'.result =>
                registry[p] \in Repos /\ registry[p] = registry[owner])
        /\ (q \in Repository /\ owner = p /\ (q \notin SealedArtifacts \/ complete) => read'.result)]_vars
SharedRecordsVisible ==
    [][\A p \in Paths, q \in Queries : Select(p,q) /\ q \in Repository /\ p \in observed /\ owner \in observed
         /\ registry[p] \in Repos /\ registry[p] = registry[owner]
         /\ (q \notin SealedArtifacts \/ complete) => read'.result]_vars
ExplicitScope ==
    [][\A p \in Paths, q \in Queries \ Repository : Select(p,q) /\ p \in observed /\ owner \in observed =>
        /\ (q \in ByInvocation => read'.path = owner)
        /\ read'.result = ((q \notin Paths \/ q = owner) /\ (q # "profile" \/ complete))]_vars
====
