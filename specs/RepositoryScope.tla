---- MODULE RepositoryScope ----
\* SQLite assigns a stable id per canonical path. One observation represents a
\* row's visibility at SELECT time, independently of subsequent regrouping.
CONSTANT Paths, Repos, None
VARIABLES registry, observed, owner, complete, read
vars == <<registry, observed, owner, complete, read>>
SealedArtifacts == {"profile", "executionLog"}
RepositoryOnly == {"recent", "palette", "executionLog"}
Queries == {"record", "pinned", "analytics", "events", "testLog"} \cup SealedArtifacts \cup RepositoryOnly
Scopes(q) == IF q \in RepositoryOnly THEN {"repository"} ELSE {"repository", "all"} \cup Paths
Init == /\ registry = [p \in Paths |-> None] /\ observed = {}
        /\ owner = None /\ complete = FALSE
        /\ read = [path |-> None, scope |-> "repository", query |-> "idle", result |-> FALSE]
Register(p, repo) ==
    /\ observed' = observed \cup {p} /\ registry' = [registry EXCEPT ![p] = repo]
    /\ UNCHANGED <<owner, complete, read>>
Attribute(p) == /\ owner = None /\ p \in observed /\ owner' = p
                /\ UNCHANGED <<registry, observed, complete, read>>
Seal == /\ ~complete /\ complete' = TRUE /\ UNCHANGED <<registry, observed, owner, read>>
Visible(p, scope) ==
    IF p \notin observed \/ owner = None THEN FALSE
    ELSE CASE scope = "repository" -> owner = p \/ (registry[p] # None /\ registry[p] = registry[owner])
           [] scope = "all" -> TRUE
           [] OTHER -> owner = scope
Select(p, q, scope) ==
    /\ read' = [path |-> p, query |-> q, scope |-> scope,
                result |-> Visible(p, scope) /\ (q \notin SealedArtifacts \/ complete)]
    /\ UNCHANGED <<registry, observed, owner, complete>>
Next == \/ \E p \in Paths, r \in Repos \cup {None} : Register(p, r)
        \/ \E p \in Paths : Attribute(p)
        \/ Seal
        \/ \E p \in Paths, q \in Queries : \E s \in Scopes(q) : Select(p, q, s)
Spec == Init /\ [][Next]_vars
TypeOK == /\ registry \in [Paths -> Repos \cup {None}] /\ observed \subseteq Paths
          /\ owner \in observed \cup {None} /\ complete \in BOOLEAN
          /\ read \in [path : Paths \cup {None}, scope : Scopes(read.query),
                       query : Queries \cup {"idle"}, result : BOOLEAN]
\* Check each SELECT against the registry at that step, including a
\* selection that returns exactly the same result as the previous one.
ReadContract ==
    [][\A p \in Paths, q \in Queries : \A s \in Scopes(q) : Select(p,q,s) =>
        /\ (read'.result => p \in observed /\ owner \in observed)
        /\ (read'.result /\ q \in SealedArtifacts => complete)
        /\ (s = "repository" /\ owner \in Paths /\ p # owner /\ read'.result =>
                registry[p] \in Repos /\ registry[p] = registry[owner])
        /\ (s = "repository" /\ owner = p /\ (q \notin SealedArtifacts \/ complete) => read'.result)]_vars
SharedRecordsVisible ==
    [][\A p \in Paths, q \in Queries : Select(p,q,"repository") /\ p \in observed /\ owner \in observed
         /\ registry[p] \in Repos /\ registry[p] = registry[owner]
         /\ (q \notin SealedArtifacts \/ complete) => read'.result]_vars
ExplicitScope ==
    [][\A p \in Paths, q \in Queries : \A s \in Scopes(q) \ {"repository"} :
         Select(p,q,s) /\ p \in observed /\ owner \in observed /\ (q \notin SealedArtifacts \/ complete)
         => read'.result = (s = "all" \/ s = owner)]_vars
====
