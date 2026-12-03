----------------------------- MODULE PreviewProcess -----------------------------
\* Browser preview IPC in src/preview.ts. Ids are fresh; callbacks retain
\* the individual id and a query's captured stopping flag after removal.
CONSTANT Ids
VARIABLES kind, owner, console, receipt, callback
vars == <<kind,owner,console,receipt,callback>>
Init == /\ kind = [i \in Ids |-> "unused"] /\ owner = {} /\ console = {}
        /\ receipt = {} /\ callback = [i \in Ids |-> "none"]
Start(i,k) == /\ kind[i] = "unused" /\ kind' = [kind EXCEPT ![i] = k]
              /\ owner' = owner \cup {i}
              /\ console' = IF k = "query" THEN console ELSE console \cup {i}
              /\ receipt' = IF k = "query" THEN receipt ELSE receipt \cup {i}
              /\ callback' = [callback EXCEPT ![i] = IF k = "run" THEN "none" ELSE "pending"]
Finish(i) == /\ owner' = owner \ {i} /\ console' = console \ {i}
Stop(i) == /\ i \in owner /\ Finish(i) /\ UNCHANGED <<kind,receipt>>
           /\ callback' = IF kind[i] = "query" THEN [callback EXCEPT ![i] = "cancelled"]
                            ELSE callback
Reply(i) == /\ callback[i] \in {"pending","cancelled"} /\ Finish(i)
            /\ callback' = [callback EXCEPT ![i] = IF @ = "cancelled" THEN "rejected" ELSE "done"]
            /\ UNCHANGED <<kind,receipt>>
Next == (\E i \in Ids : (\E k \in {"build/test","run","query"} : Start(i,k))
                        \/ Stop(i) \/ Reply(i))
        \/ (owner = {} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
ConsoleOwnership == console = {i \in owner : kind[i] # "query"}
Recorded == receipt = {i \in Ids : kind[i] \in {"build/test","run"}}
StoppedQuery == \A i \in Ids : callback[i] \in {"cancelled","rejected"} => i \notin owner
NoRevival == [][\A i \in Ids : (kind[i] # "unused" /\ i \notin owner) => i \notin owner']_vars
=============================================================================
