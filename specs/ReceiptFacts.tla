---- MODULE ReceiptFacts ----
\* Two independently optional columns distinguish all-or-nothing save from
\* accidentally publishing a prefix before discovering a contradiction.
CONSTANT Fields, Values, Unknown
VARIABLES stored, sealed, incoming, phase, result
vars == <<stored, sealed, incoming, phase, result>>
Facts == [Fields -> Values \cup {Unknown}]
Empty == [f \in Fields |-> Unknown]
Init == /\ stored = Empty /\ sealed = FALSE /\ incoming = Empty
        /\ phase = "idle" /\ result = "none"
Begin(facts) == /\ phase = "idle" /\ incoming' = facts
                /\ phase' = IF sealed THEN "replay" ELSE "record"
                /\ result' = "none" /\ UNCHANGED <<stored, sealed>>
Supersede == /\ phase = "record" /\ phase' = "stale"
             /\ UNCHANGED <<stored, sealed, incoming, result>>
Disagrees == \E f \in Fields : stored[f] # Unknown /\ incoming[f] # Unknown
                              /\ stored[f] # incoming[f]
Save(last, ioOK) ==
    LET accept == ioOK /\ phase # "stale" /\ ~Disagrees
        write == accept /\ phase = "record"
    IN /\ phase # "idle" /\ phase' = "idle"
       /\ result' = IF accept THEN "ok" ELSE "error"
       /\ stored' = IF write THEN [f \in Fields |-> IF stored[f] = Unknown
                                                    THEN incoming[f] ELSE stored[f]]
                    ELSE stored
       /\ sealed' = (sealed \/ (write /\ last)) /\ incoming' = Empty
Next == \/ \E facts \in Facts : Begin(facts)
        \/ Supersede \/ \E last, ioOK \in BOOLEAN : Save(last, ioOK)
Spec == Init /\ [][Next]_vars
TypeOK == /\ stored \in Facts /\ incoming \in Facts /\ sealed \in BOOLEAN
          /\ phase \in {"idle","record","stale","replay"} /\ result \in {"none","ok","error"}
KnownFactsStay == [][\A f \in Fields : stored[f] # Unknown => stored'[f] = stored[f]]_vars
AtomicReject == [][(phase # "idle" /\ result' = "error") => UNCHANGED <<stored, sealed>>]_vars
ReplayIsReadOnly == [][sealed => UNCHANGED <<stored, sealed>>]_vars
RejectConflict == [][(phase # "idle" /\ phase' = "idle" /\ Disagrees) => result' = "error"]_vars
AcceptNewFacts == [][(phase = "record" /\ result' = "ok") =>
                     (\A f \in Fields : incoming[f] # Unknown => stored'[f] = incoming[f])]_vars
====
