----------------------------- MODULE ProducerReveal -----------------------------
\* Bounded rows and unique payload incarnations model TargetActions' keyed
\* DOM and captured row.isConnected across a tick. Repeated identical
\* requests can coalesce for the stale-scroll safety property.
Rows == {"first","second"}
Payloads == {"original","replacement"}
VARIABLES payload, open, highlighted, queue, scrolled
vars == <<payload,open,highlighted,queue,scrolled>>
Init == payload = "original" /\ open = {} /\ highlighted = "none" /\ queue = {} /\ scrolled = "none"
Trace(r) == payload # "gone" /\ highlighted' = r /\ open' = open \cup {r}
            /\ queue' = queue \cup {<<payload,r>>} /\ scrolled' = "none" /\ UNCHANGED payload
Toggle(r) == payload # "gone" /\ open' = (IF r \in open THEN open \ {r} ELSE open \cup {r})
             /\ scrolled' = "none" /\ UNCHANGED <<payload,highlighted,queue>>
Replace(next) == ((payload = "original" /\ next = "replacement") \/ (payload \in Payloads /\ next = "gone"))
                 /\ payload' = next /\ open' = {} /\ highlighted' = "none" /\ scrolled' = "none"
                 /\ UNCHANGED queue
Tick(job) == job \in queue /\ queue' = queue \ {job}
             /\ scrolled' = (IF job = <<payload,highlighted>> THEN job ELSE "none")
             /\ UNCHANGED <<payload,open,highlighted>>
Next == (\E r \in Rows : Trace(r) \/ Toggle(r)) \/ Replace("replacement") \/ Replace("gone")
        \/ (\E job \in queue : Tick(job)) \/ (payload = "gone" /\ queue = {} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
ScrollCurrent == scrolled = "none" \/ (payload \in Payloads /\ scrolled = <<payload,highlighted>>)
NoStaleSelection == payload # "gone" \/ (highlighted = "none" /\ open = {})
=============================================================================
