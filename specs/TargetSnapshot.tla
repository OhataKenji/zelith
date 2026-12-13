-------------------------- MODULE TargetSnapshot --------------------------
\* A view token changes on workspace or scope replacement. A Target read keeps
\* its canonical path's slot until the transport replies. Normal Bazel exits
\* release the lock before replying. An abnormal stop or an independent holder
\* may still cause the next call to fail; the server's lock is not a UI signal.
\* An inspector read stands for static detail or an entire phase.
CONSTANT Paths, Tokens
Labels == {"a", "b"}
None == "none"
Outcomes == {"ok", "partial", "failed"}
VARIABLES view, wanted, active, snapshot, selected, detail, error
vars == <<view, wanted, active, snapshot, selected, detail, error>>

Init ==
    /\ view \in [path: Paths, token: Tokens]
    /\ wanted = TRUE /\ active = {}
    /\ snapshot = {} /\ selected = None /\ detail = None /\ error = None

Replace(path, token) ==
    /\ token # view.token /\ \A r \in active : r.owner.token # token
    /\ view' = [path |-> path, token |-> token]
    /\ wanted' = TRUE /\ snapshot' = {} /\ selected' = None
    /\ detail' = None /\ error' = None
    /\ UNCHANGED active

\* While wanted is already true, another refresh of this view is a no-op.
Refresh ==
    /\ ~wanted /\ wanted' = TRUE /\ error' = None
    /\ UNCHANGED <<view, active, snapshot, selected, detail>>

Choose(label) ==
    /\ label \in snapshot \cup {None} /\ label # selected
    /\ selected' = label /\ detail' = None
    /\ active' = {IF r.owner = view /\ r.kind = "detail"
                  THEN [r EXCEPT !.retired = TRUE] ELSE r : r \in active}
    /\ UNCHANGED <<view, wanted, snapshot, error>>

BusyIn(path, reads) == \E r \in reads : r.owner.path = path
Busy(path) == BusyIn(path, active)
Admit(kind) ==
    /\ ~Busy(view.path)
    /\ IF kind = "list" THEN wanted ELSE ~wanted /\ selected # None /\ detail = None
    /\ active' = active \cup {[owner |-> view, kind |-> kind, result |-> "running",
                             label |-> IF kind = "list" THEN None ELSE selected,
                             retired |-> FALSE]}
    /\ UNCHANGED <<view, wanted, snapshot, selected, detail, error>>

SettleChild(r, outcome) ==
    /\ r \in active /\ r.result = "running"
    /\ (outcome = "partial" => r.kind = "list")
    /\ active' = (active \ {r}) \cup {[r EXCEPT !.result = outcome]}
    /\ UNCHANGED <<view, wanted, snapshot, selected, detail, error>>

Reply(r, data) ==
    /\ r \in active /\ r.result # "running" /\ active' = active \ {r}
    /\ IF r.owner # view \/ r.retired
       THEN UNCHANGED <<wanted, snapshot, selected, detail, error>>
       ELSE IF r.kind = "list"
            THEN /\ wanted' = FALSE /\ error' = IF r.result = "ok" THEN None ELSE r.result
                 /\ IF r.result = "failed" THEN UNCHANGED <<snapshot, selected, detail>>
                    ELSE /\ snapshot' = data /\ detail' = None
                         /\ selected' = IF selected \in data THEN selected ELSE None
            ELSE /\ detail' = IF r.result = "ok" THEN r.label ELSE detail
                 /\ UNCHANGED <<wanted, snapshot, selected, error>>
    /\ UNCHANGED view

SettleChildOn(path) ==
    \E r \in active, outcome \in Outcomes : r.owner.path = path /\ SettleChild(r, outcome)
ReplyOn(path) ==
    \E r \in active, data \in SUBSET Labels :
        /\ r.owner.path = path
        /\ (r.result = "partial" => data # {})
        /\ Reply(r, data)

Next == Refresh \/ Admit("list") \/ Admit("detail")
        \/ (\E i \in Labels \cup {None} : Choose(i))
        \/ (\E p \in Paths : SettleChildOn(p) \/ ReplyOn(p)
                             \/ (\E t \in Tokens : Replace(p, t)))

Spec == Init /\ [][Next]_vars /\ WF_vars(Admit("list"))
        /\ \A p \in Paths : WF_vars(SettleChildOn(p)) /\ WF_vars(ReplyOn(p))

SelectionPresent == selected = None \/ selected \in snapshot
DetailMatchesSelection == detail = None \/ detail = selected
OneReadPerPath ==
    \A a, b \in active : a.owner.path = b.owner.path => a = b
IndependentPaths == (wanted /\ ~Busy(view.path)) => ENABLED Admit("list")
ListAdmission ==
    [][\A r \in active' :
        (r \notin active /\ r.result = "running" /\ r.kind = "list") =>
          wanted /\ r.owner = view /\ ~Busy(view.path)]_vars
Settled(r) == r \in active /\ ~BusyIn(r.owner.path, active')
RetiredCannotPublish ==
    [][(\E r \in active : Settled(r) /\ (r.owner # view \/ r.retired)) =>
        UNCHANGED <<wanted, snapshot, selected, detail, error>>]_vars
CurrentDetailCanPublish ==
    [][\A r \in active : (Settled(r) /\ r.result = "ok" /\
         r.owner = view /\ ~r.retired /\ r.kind = "detail") => detail' = r.label]_vars
DemandServed ==
    [][(wanted /\ ~wanted' /\ view = view') =>
        \E r \in active : Settled(r) /\ r.owner = view /\
                          r.kind = "list" /\ r.result # "running"]_vars
FailureKeepsTree ==
    [][(wanted /\ ~wanted' /\ error' = "failed") =>
        UNCHANGED <<snapshot, selected, detail>>]_vars
\* If a view stays current and stops changing, its list demand cannot stall.
Drains == \A p \in Paths, t \in Tokens :
    ~<>[](view = [path |-> p, token |-> t] /\ wanted)
===========================================================================
