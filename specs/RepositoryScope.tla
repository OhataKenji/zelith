---- MODULE RepositoryScope ----
\* SQLite assigns a stable id per canonical path. One observation represents a
\* row's visibility at SELECT time, independently of subsequent regrouping.
CONSTANT Paths, Repos, None
VARIABLES registry, observed, owner, complete, read
vars == <<registry, observed, owner, complete, read>>
SealedArtifacts == {"profile", "executionLog"}
Queries == {"record", "pinned", "analytics", "events"} \cup SealedArtifacts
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
Select(p, q) == /\ read' = [path |-> p, query |-> q,
                            result |-> Visible(p) /\ (q \notin SealedArtifacts \/ complete)]
                /\ UNCHANGED <<registry, observed, owner, complete>>
Next == \/ \E p \in Paths, r \in Repos \cup {None} : Register(p, r)
        \/ \E p \in Paths : Attribute(p)
        \/ Seal
        \/ \E p \in Paths, q \in Queries : Select(p, q)
Spec == Init /\ [][Next]_vars
TypeOK == /\ registry \in [Paths -> Repos \cup {None}] /\ observed \subseteq Paths
          /\ owner \in observed \cup {None} /\ complete \in BOOLEAN
          /\ read \in [path : Paths \cup {None}, query : Queries \cup {"idle"}, result : BOOLEAN]
\* Check each SELECT against the registry at that step, including a
\* selection that returns exactly the same result as the previous one.
ReadContract ==
    [][\A p \in Paths, q \in Queries : Select(p,q) =>
        /\ (read'.result => p \in observed /\ owner \in observed)
        /\ (read'.result /\ q \in SealedArtifacts => complete)
        /\ (owner \in Paths /\ p # owner /\ read'.result =>
                registry[p] \in Repos /\ registry[p] = registry[owner])
        /\ (owner = p /\ (q \notin SealedArtifacts \/ complete) => read'.result)]_vars
SharedRecordsVisible ==
    [][\A p \in Paths, q \in Queries : Select(p,q) /\ p \in observed /\ owner \in observed
         /\ registry[p] \in Repos /\ registry[p] = registry[owner]
         /\ (q \notin SealedArtifacts \/ complete) => read'.result]_vars
====
