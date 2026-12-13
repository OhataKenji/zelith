------------------------------ MODULE Receipt ------------------------------
EXTENDS Naturals
CONSTANT Streams, Limit
VARIABLES stream, current, complete, superseded, hasOwner
vars == <<stream, current, complete, superseded, hasOwner>>
Empty == [phase |-> "unused", replay |-> FALSE, first |-> 0, last |-> 0,
          sealed |-> FALSE, flushed |-> FALSE, saved |-> FALSE, ack |-> 0, seen |-> {},
          published |-> 0, notified |-> 0]
Init == /\ stream = [s \in Streams |-> Empty] /\ current = "none"
        /\ complete = FALSE /\ superseded = {} /\ hasOwner = FALSE

Pending(r) == r.published > r.notified

Begin(s) == /\ stream[s].phase = "unused"
            /\ stream' = [stream EXCEPT ![s].phase = "receive", ![s].replay = complete]
            /\ current' = IF complete THEN current ELSE s
            /\ superseded' = IF complete \/ current = "none" THEN superseded
                             ELSE superseded \cup {current}
            /\ UNCHANGED <<complete, hasOwner>>

\* A last_message seals Bazel payloads but not outer stream wrappers.
Append(s) == LET r == stream[s] IN
             /\ r.phase = "receive" /\ ~Pending(r)
             /\ \E n \in 1..Limit, kind \in {"wrapper", "bazel", "last", "started", "owner"} :
                 /\ IF r.first = 0 THEN r.replay \/ n = 1 ELSE n = r.last + 1
                 /\ ~r.sealed \/ kind = "wrapper"
                 /\ (kind \in {"started", "owner"} => r.replay \/ current = s)
                 /\ hasOwner' = (hasOwner \/ (~r.replay /\ kind = "owner"))
                 /\ stream' = [stream EXCEPT ![s].first = IF r.first = 0 THEN n ELSE r.first,
                                             ![s].seen = r.seen \cup {n}, ![s].last = n,
                                             ![s].sealed = r.sealed \/ kind = "last",
                                             ![s].published =
                                               IF ~r.replay /\ hasOwner' /\ kind \in {"started", "owner"}
                                               THEN @ + 1 ELSE @]
             /\ UNCHANGED <<current, complete, superseded>>

EOF(s) == /\ stream[s].phase = "receive" /\ stream[s].last > 0 /\ ~Pending(stream[s])
          /\ stream' = [stream EXCEPT ![s].phase = "save", ![s].flushed = TRUE]
          /\ UNCHANGED <<current, complete, superseded, hasOwner>>

Commit(s) == LET r == stream[s] IN
             /\ r.phase = "save"
             /\ r.replay \/ (current = s /\ ~complete)
             /\ stream' = [stream EXCEPT ![s].phase = "ack", ![s].saved = TRUE,
                                         ![s].published = IF ~r.replay /\ hasOwner THEN @+1 ELSE @]
             /\ complete' = (complete \/ r.sealed)
             /\ UNCHANGED <<current, superseded, hasOwner>>

Partial(s) == LET r == stream[s] IN
              /\ r.phase = "receive" /\ ~Pending(r)
              /\ current = s /\ ~complete
              /\ stream' = [stream EXCEPT ![s].phase = "closed", ![s].flushed = TRUE,
                                          ![s].published = IF hasOwner THEN @+1 ELSE @]
              /\ UNCHANGED <<current, complete, superseded, hasOwner>>

\* A different stream may reserve between this commit and notification.
Notify(s) == /\ Pending(stream[s])
             /\ stream' = [stream EXCEPT ![s].notified = @+1]
             /\ UNCHANGED <<current, complete, superseded, hasOwner>>

QueueAck(s) == LET r == stream[s] IN
               /\ r.phase = "ack" /\ r.ack < r.last /\ ~Pending(r)
               /\ stream' = [stream EXCEPT ![s].ack = IF r.ack = 0 THEN r.first ELSE r.ack + 1]
               /\ UNCHANGED <<current, complete, superseded, hasOwner>>

\* Failure before a save commits (or disconnect while sending ACKs).
Close(s) == /\ stream[s].phase \in {"receive", "save", "ack"}
            /\ ~Pending(stream[s])
            /\ stream' = [stream EXCEPT ![s].phase = "closed"]
            /\ UNCHANGED <<current, complete, superseded, hasOwner>>
Done == /\ \A s \in Streams : stream[s].phase = "closed" /\ ~Pending(stream[s])
        /\ UNCHANGED vars
Next == (\E s \in Streams : Begin(s) \/ Append(s) \/ EOF(s) \/ Commit(s)
                            \/ Partial(s) \/ Notify(s) \/ QueueAck(s) \/ Close(s)) \/ Done
Spec == Init /\ [][Next]_vars
AckAfterSave == \A s \in Streams : LET r == stream[s] IN
                 r.ack > 0 => r.flushed /\ r.saved /\ r.ack \in r.first..r.last
RangeRules == \A s \in Streams : LET r == stream[s] IN
              r.last > 0 => r.first \in 1..r.last /\ (~r.replay => r.first = 1)
AckSeen == \A s \in Streams : stream[s].ack > 0 => stream[s].ack \in stream[s].seen
ContiguousAcks == [][\A s \in Streams : LET r == stream[s] IN
                      stream'[s].ack # r.ack =>
                      stream'[s].ack = (IF r.ack = 0 THEN r.first ELSE r.ack + 1)]_vars
CompleteHasWitness == complete => \E s \in Streams :
                      ~stream[s].replay /\ stream[s].saved /\ stream[s].sealed
NoStaleCommit == [][\A s \in superseded : stream'[s].saved = stream[s].saved]_vars
CompleteIsFinal == [][complete => complete' /\ current' = current]_vars
NotifyAfterPublication == [][\A s \in Streams :
    stream'[s].notified # stream[s].notified => Pending(stream[s])]_vars
ScopedCurrentPublication == [][\A s \in Streams :
    stream'[s].published # stream[s].published =>
       s = current /\ ~complete /\ hasOwner' /\ ~stream[s].replay]_vars
ReplaySilent == \A s \in Streams : stream[s].replay => stream[s].published = 0
ClosingSavePublishes == [][\A s \in Streams :
    LET before == stream[s]
        after == stream'[s]
        finalized == before.phase = "save" /\ after.phase = "ack" /\ ~before.replay
        partial == before.phase = "receive" /\ after.phase = "closed" /\ after.flushed
    IN (finalized \/ partial) /\ hasOwner => after.published = before.published + 1]_vars
=============================================================================
