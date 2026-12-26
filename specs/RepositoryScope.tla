---- MODULE RepositoryScope ----
\* SQLite assigns a stable id per canonical path. One observation represents a
\* row's visibility at SELECT time, independently of subsequent regrouping.
CONSTANT Paths, Repos, None
VARIABLES registry, observed, owner, complete, read
vars == <<registry, observed, owner, complete, read>>
SealedArtifacts == {"profile", "executionLog"}
Filtered == {"history", "pinned", "analytics"}
ByInvocation == {"events", "testLog", "profile", "comparison"}
Queries == {"record", "recent", "palette", "executionLog"} \cup Filtered \cup ByInvocation
Scopes(q) == IF q \in Filtered THEN {None, "*"} \cup Paths ELSE {None}
Init == /\ registry = [p \in Paths |-> None] /\ observed = {}
        /\ owner = None /\ complete = FALSE
        /\ read = [path |-> None, scope |-> None, query |-> "idle", result |-> FALSE]
Register(p, repo) ==
    /\ observed' = observed \cup {p} /\ registry' = [registry EXCEPT ![p] = repo]
    /\ UNCHANGED <<owner, complete, read>>
Attribute(p) == /\ owner = None /\ p \in observed /\ owner' = p
                /\ UNCHANGED <<registry, observed, complete, read>>
Seal == /\ ~complete /\ complete' = TRUE /\ UNCHANGED <<registry, observed, owner, read>>
Visible(p) ==
    IF p \notin observed \/ owner = None THEN FALSE
    ELSE owner = p \/ (registry[p] # None /\ registry[p] = registry[owner])
\* Saved reads use the owner of the invocation ID (the left ID for Compare).
\* ComparisonScope checks the right ID within that owner's repository.
Select(p, q, scope) ==
    /\ LET path == IF q \in ByInvocation THEN owner ELSE p
           matches == IF scope = None THEN Visible(path) ELSE scope \in {owner, "*"}
       IN read' = [path |-> path, query |-> q, scope |-> scope,
                   result |-> p \in observed /\ owner \in observed /\ matches /\
                              (q \notin SealedArtifacts \/ complete)]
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
        /\ (q \in ByInvocation /\ read'.result => read'.path = owner)
        /\ (s = None /\ q \notin ByInvocation /\ owner \in Paths /\ p # owner /\ read'.result =>
                registry[p] \in Repos /\ registry[p] = registry[owner])
        /\ (s = None /\ p \in observed /\ owner \in observed /\ (owner = p \/ q \in ByInvocation)
            /\ (q \notin SealedArtifacts \/ complete) => read'.result)]_vars
SharedRecordsVisible ==
    [][\A p \in Paths, q \in Queries : Select(p,q,None) /\ p \in observed /\ owner \in observed
         /\ registry[p] \in Repos /\ registry[p] = registry[owner]
         /\ (q \notin SealedArtifacts \/ complete) => read'.result]_vars
ExplicitScope ==
    [][\A p \in Paths, q \in Filtered, s \in Paths \cup {"*"} :
         Select(p,q,s) /\ p \in observed /\ owner \in observed
         => read'.result = (s = "*" \/ s = owner)]_vars
====
