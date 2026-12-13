-------------------------- MODULE TargetSnapshot --------------------------
\* A view token changes on workspace or scope replacement. A Target read keeps
\* its canonical path's slot until the transport replies, after Bazel releases
\* its lock. Detail and staged phase reads are abstract competing Target work.
CONSTANT Paths, Tokens
Labels == {"a", "b"}
None == "none"
Outcomes == {"ok", "partial", "failed"}
VARIABLES view, wanted, active, snapshot, selected, error
vars == <<view, wanted, active, snapshot, selected, error>>

Init ==
    /\ view \in [path: Paths, token: Tokens]
    /\ wanted = TRUE /\ active = {}
    /\ snapshot = {} /\ selected = None /\ error = None

Replace(path, token) ==
    /\ token # view.token /\ \A r \in active : r.owner.token # token
    /\ view' = [path |-> path, token |-> token]
    /\ wanted' = TRUE /\ snapshot' = {} /\ selected' = None /\ error' = None
    /\ UNCHANGED active

\* While wanted is already true, another refresh of this view is a no-op.
Refresh ==
    /\ ~wanted /\ wanted' = TRUE /\ error' = None
    /\ UNCHANGED <<view, active, snapshot, selected>>

Choose(label) ==
    /\ label \in snapshot \cup {None} /\ selected' = label
    /\ UNCHANGED <<view, wanted, active, snapshot, error>>

Busy(path) == \E r \in active : r.owner.path = path
Admit(kind) ==
    /\ ~Busy(view.path)
    /\ IF kind = "list" THEN wanted ELSE ~wanted /\ selected # None
    /\ active' = active \cup {[owner |-> view, kind |-> kind, held |-> TRUE]}
    /\ UNCHANGED <<view, wanted, snapshot, selected, error>>

Release(r) ==
    /\ r \in active /\ r.held
    /\ active' = (active \ {r}) \cup {[r EXCEPT !.held = FALSE]}
    /\ UNCHANGED <<view, wanted, snapshot, selected, error>>

Reply(r, outcome, data) ==
    /\ r \in active /\ ~r.held /\ active' = active \ {r}
    /\ IF r.kind = "list" /\ r.owner = view
       THEN /\ wanted' = FALSE /\ error' = IF outcome = "ok" THEN None ELSE outcome
            /\ IF outcome = "failed" THEN UNCHANGED <<snapshot, selected>>
               ELSE /\ snapshot' = data
                    /\ selected' = IF selected \in data THEN selected ELSE None
       ELSE UNCHANGED <<wanted, snapshot, selected, error>>
    /\ UNCHANGED view

ReleaseOn(path) == \E r \in active : r.owner.path = path /\ Release(r)
ReplyOn(path) ==
    \E r \in active, outcome \in Outcomes, data \in SUBSET Labels :
        /\ r.owner.path = path
        /\ (outcome = "partial" => data # {})
        /\ Reply(r, outcome, data)

Next == Refresh \/ Admit("list") \/ Admit("detail")
        \/ (\E i \in Labels \cup {None} : Choose(i))
        \/ (\E p \in Paths : ReleaseOn(p) \/ ReplyOn(p)
                             \/ (\E t \in Tokens : Replace(p, t)))

Spec == Init /\ [][Next]_vars /\ WF_vars(Admit("list"))
        /\ \A p \in Paths : WF_vars(ReleaseOn(p)) /\ WF_vars(ReplyOn(p))

SelectionPresent == selected = None \/ selected \in snapshot
OneReadPerPath ==
    \A a, b \in active : a.owner.path = b.owner.path => a = b
IndependentPaths == (wanted /\ ~Busy(view.path)) => ENABLED Admit("list")
ListAdmission ==
    [][\A r \in active' :
        (r \notin active /\ r.held /\ r.kind = "list") =>
          wanted /\ r.owner = view /\ ~Busy(view.path)]_vars
RetiredCannotPublish ==
    [][(\E r \in active \ active' : ~r.held /\ r.owner # view) =>
        UNCHANGED <<wanted, snapshot, selected, error>>]_vars
FailureKeepsTree ==
    [][(wanted /\ ~wanted' /\ error' = "failed") =>
        UNCHANGED <<snapshot, selected>>]_vars
\* If a view stays current and stops changing, its list demand cannot stall.
Drains == \A p \in Paths, t \in Tokens :
    ~<>[](view = [path |-> p, token |-> t] /\ wanted)
===========================================================================
