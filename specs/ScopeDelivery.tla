---------------------------- MODULE ScopeDelivery --------------------------
EXTENDS Naturals, Sequences
CONSTANT Paths, MaxSaves
\* Two registered roots, live session, discovery ready. Workspace decides
\* which picks succeed. TargetSnapshot checks ownership of retired reads.
VARIABLES edits, registry, pending, revision, rows, active, loading, targets
vars == <<edits, registry, pending, revision, rows, active, loading, targets>>
Initial == [p \in Paths |-> "all"]
Empty == [path |-> "none", scope |-> "none"]
Query(p, data) == [path |-> p, scope |-> data[p]]
Init == /\ edits = <<>> /\ registry = Initial /\ pending = {}
        /\ revision = 0 /\ rows = Initial /\ active \in Paths
        /\ loading = Query(active, rows) /\ targets = Empty

\* Native commits are synchronous. The reply captures the entire registry.
Save(scope) ==
    /\ Len(edits) < MaxSaves
    /\ edits' = Append(edits, [path |-> active, scope |-> scope])
    /\ registry' = [registry EXCEPT ![active] = scope]
    /\ pending' = pending \cup {[rev |-> Len(edits'), data |-> registry']}
    /\ UNCHANGED <<revision, rows, active, loading, targets>>

Refresh ==
    /\ loading' = Query(active', rows') /\ targets' = Empty
Switch(p) ==
    /\ p # active /\ active' = p
    /\ UNCHANGED <<edits, registry, pending, revision, rows>>
    /\ Refresh
Deliver ==
    \E msg \in pending :
        /\ pending' = pending \ {msg}
        /\ UNCHANGED <<edits, registry, active>>
        /\ IF msg.rev > revision
           THEN /\ revision' = msg.rev /\ rows' = msg.data
                /\ IF rows'[active] # rows[active] THEN Refresh
                   ELSE UNCHANGED <<loading, targets>>
           ELSE UNCHANGED <<revision, rows, loading, targets>>
Complete ==
    /\ loading # Empty /\ targets' = loading /\ loading' = Empty
    /\ UNCHANGED <<edits, registry, pending, revision, rows, active>>
Next == (\E s \in {"all","narrow"} : Save(s)) \/ (\E p \in Paths : Switch(p))
        \/ Deliver \/ Complete
Spec == Init /\ [][Next]_vars /\ WF_vars(Deliver) /\ WF_vars(Complete)

\* Derive the expected scope from user edits, independent of DTO contents.
Expected(p,r) ==
    LET indices == {i \in 1..r : edits[i].path = p}
    IN IF indices = {} THEN Initial[p]
       ELSE edits[CHOOSE i \in indices : \A j \in indices : i >= j].scope
CorrectScopes == \A p \in Paths :
    /\ registry[p] = Expected(p,Len(edits))
    /\ rows[p] = Expected(p,revision)
CurrentTargets == targets = Empty \/ targets = Query(active,rows)
NoRollback == [][revision' >= revision]_vars
SaveCannotSelect == [][Len(edits') > Len(edits) \/ pending \ pending' # {} =>
    UNCHANGED active]_vars
\* With finite saves, successful delivery and a stable selection, the
\* visible targets eventually reflect the latest committed scope.
Converges == \A p \in Paths : (<>[](active = p)) =>
    <>[](revision = Len(edits) /\ targets = Query(p,registry))
=============================================================================
