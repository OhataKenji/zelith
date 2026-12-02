---- MODULE TraceGrant ----
\* PendingTrace owns one slot. Once taken, a file belongs to the reader.
EXTENDS FiniteSets
CONSTANT Tokens, None
VARIABLES slot, issued, opening, reading, spent, returned
vars == <<slot, issued, opening, reading, spent, returned>>

Init == /\ slot = None /\ issued = {} /\ opening = {}
        /\ reading = {} /\ spent = {} /\ returned = {}

Begin(t) == /\ t \notin issued
            /\ issued' = issued \cup {t} /\ opening' = opening \cup {t}
            /\ slot' = t
            /\ UNCHANGED <<reading, spent, returned>>

\* A failed open returns early and leaves the current reservation unfinished.
Resolve(t, ok) == /\ t \in opening
                  /\ opening' = opening \ {t}
                  /\ returned' = IF ok /\ slot = t THEN returned \cup {t} ELSE returned
                  /\ UNCHANGED <<slot, issued, reading, spent>>

Take(t) == /\ slot = t
           /\ slot' = None /\ spent' = spent \cup {t}
           /\ reading' = IF t \in returned THEN reading \cup {t} ELSE reading
           /\ UNCHANGED <<issued, opening, returned>>

Drain(t) == /\ t \in reading
            /\ reading' = reading \ {t}
            /\ UNCHANGED <<slot, issued, opening, spent, returned>>

Next == \/ \E t \in Tokens : Begin(t) \/ Take(t) \/ Drain(t)
                              \/ (\E ok \in BOOLEAN : Resolve(t, ok))
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
TypeOK == /\ slot \in issued \cup {None} /\ issued \subseteq Tokens
          /\ opening \subseteq issued /\ spent \subseteq issued
          /\ returned \subseteq issued /\ reading \subseteq Tokens
SingleUse == slot \notin spent
OnlyGrantedReads == reading \subseteq (spent \cap returned)
NoStalePublication == [][\A t \in returned' \ returned : slot = t /\ t \in opening]_vars
NoSecondRead == [][\A t \in reading' \ reading : t \notin spent]_vars
====
