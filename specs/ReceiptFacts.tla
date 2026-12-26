---- MODULE ReceiptFacts ----
\* Two independently optional columns distinguish all-or-nothing save from
\* accidentally publishing a prefix before discovering a contradiction.
CONSTANT Fields, Values, Unknown, Workspace
VARIABLES stored, sealed, incoming, phase, result, failedTests
vars == <<stored, sealed, incoming, phase, result, failedTests>>
Counts == {Unknown, "zero", "positive"}
Facts == [Fields -> Values \cup {Unknown}]
Empty == [f \in Fields |-> Unknown]
Init == /\ stored = Empty /\ sealed = FALSE /\ incoming = Empty
        /\ phase = "idle" /\ result = "none" /\ failedTests = Unknown
Begin(facts) == /\ phase = "idle" /\ incoming' = facts
                /\ phase' = IF sealed THEN "replay" ELSE "record"
                /\ result' = "none" /\ UNCHANGED <<stored, sealed, failedTests>>
Supersede == /\ phase = "record" /\ phase' = "stale"
             /\ UNCHANGED <<stored, sealed, incoming, result, failedTests>>
Disagrees == \E f \in Fields : stored[f] # Unknown /\ incoming[f] # Unknown
                              /\ stored[f] # incoming[f]
\* Each Save represents one transaction, including a mid-stream or partial save.
Save(last, ioOK, count) ==
    LET accept == ioOK /\ phase # "stale" /\ ~Disagrees
        write == accept /\ phase = "record"
        owned == stored[Workspace] # Unknown \/ incoming[Workspace] # Unknown
    IN /\ phase # "idle" /\ phase' = "idle"
       /\ result' = CASE ~accept -> "error"
                         [] write /\ owned -> "published"
                         [] OTHER -> "ok"
       /\ stored' = IF write THEN [f \in Fields |-> IF stored[f] = Unknown
                                                    THEN incoming[f] ELSE stored[f]]
                    ELSE stored
       /\ sealed' = (sealed \/ (write /\ last)) /\ incoming' = Empty
       /\ failedTests' = IF write /\ last THEN count ELSE failedTests
Next == \/ \E facts \in Facts : Begin(facts)
        \/ Supersede \/ \E last, ioOK \in BOOLEAN, count \in Counts : Save(last, ioOK, count)
Spec == Init /\ [][Next]_vars
TypeOK == /\ stored \in Facts /\ incoming \in Facts /\ sealed \in BOOLEAN
          /\ failedTests \in Counts
          /\ phase \in {"idle","record","stale","replay"}
          /\ result \in {"none","ok","published","error"}
KnownFactsStay == [][\A f \in Fields : stored[f] # Unknown => stored'[f] = stored[f]]_vars
CountNeedsComplete == failedTests # Unknown => sealed
AtomicReject == [][(phase # "idle" /\ result' = "error") => UNCHANGED <<stored, sealed, failedTests>>]_vars
ReplayIsReadOnly == [][sealed => UNCHANGED <<stored, sealed, failedTests>>]_vars
RejectConflict == [][(phase # "idle" /\ phase' = "idle" /\ Disagrees) => result' = "error"]_vars
AcceptNewFacts == [][(phase = "record" /\ result' \in {"ok","published"}) =>
                     (\A f \in Fields : incoming[f] # Unknown => stored'[f] = incoming[f])]_vars
\* Check the returned publication against the row after the transaction.
PublicationCorrect == [][(phase # "idle" /\ phase' = "idle") =>
    ((result' = "published") <=>
     (phase = "record" /\ result' # "error" /\ stored'[Workspace] # Unknown))]_vars
====
