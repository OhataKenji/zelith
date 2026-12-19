----------------------------- MODULE PreviewProcess -----------------------------
\* Browser preview IPC in src/preview.ts. Ids are fresh; callbacks retain
\* the individual id and a query's captured stopping flag after removal.
CONSTANT Ids
VARIABLES kind, owner, console, receipt, callback, graphs
vars == <<kind,owner,console,receipt,callback,graphs>>
Init == /\ kind = [i \in Ids |-> "unused"] /\ owner = {} /\ console = {}
        /\ graphs = {} /\ receipt = {} /\ callback = [i \in Ids |-> "none"]
Queries == {"query","aquery"}
Start(i,k) == /\ kind[i] = "unused" /\ kind' = [kind EXCEPT ![i] = k]
              /\ graphs' = IF k = "aquery" THEN graphs \cup {i} ELSE graphs
              /\ owner' = owner \cup {i}
              /\ console' = IF k \in Queries THEN console ELSE console \cup {i}
              /\ receipt' = IF k \in Queries THEN receipt ELSE receipt \cup {i}
              /\ callback' = [callback EXCEPT ![i] = IF k = "interactive" THEN "none" ELSE "pending"]
Finish(i) == /\ owner' = owner \ {i} /\ console' = console \ {i}
Stop(i) == /\ i \in owner /\ Finish(i) /\ UNCHANGED <<kind,receipt,graphs>>
           /\ callback' = IF kind[i] \in Queries THEN [callback EXCEPT ![i] = "cancelled"]
                            ELSE callback
Reply(i) == /\ callback[i] \in {"pending","cancelled"} /\ Finish(i)
            /\ callback' = [callback EXCEPT ![i] = IF @ = "cancelled" THEN "rejected" ELSE "done"]
            /\ graphs' = IF callback[i] = "cancelled" THEN graphs \ {i} ELSE graphs
            /\ UNCHANGED <<kind,receipt>>
Release(i) == /\ i \in graphs /\ callback[i] = "done"
              /\ graphs' = graphs \ {i} /\ UNCHANGED <<kind,owner,console,receipt,callback>>
Next == (\E i \in Ids : (\E k \in {"timed","interactive"} \cup Queries : Start(i,k))
                        \/ Stop(i) \/ Reply(i) \/ Release(i))
        \/ (owner = {} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
ConsoleOwnership == console = {i \in owner : kind[i] \notin Queries}
Recorded == receipt = {i \in Ids : kind[i] \in {"timed","interactive"}}
GraphLifetime == /\ \A i \in graphs : kind[i] = "aquery" /\ callback[i] # "rejected"
                 /\ \A i \in Ids : kind[i] = "aquery" /\ callback[i] \in {"pending","cancelled"}
                                    => i \in graphs
GraphDelivered == [][\A i \in Ids : kind[i] = "aquery" /\ callback[i] = "pending"
                     /\ callback'[i] = "done" => i \in graphs']_vars
StoppedQuery == \A i \in Ids : callback[i] \in {"cancelled","rejected"} => i \notin owner
NoRevival == [][\A i \in Ids : (kind[i] # "unused" /\ i \notin owner) => i \notin owner']_vars
=============================================================================
