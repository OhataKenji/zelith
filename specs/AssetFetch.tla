------------------------------- MODULE AssetFetch -------------------------------
\* scripts/fetch-perfetto.mjs. Workers synchronously take distinct manifest
\* entries. A private temp file separates verification from publication.
EXTENDS FiniteSets
CONSTANTS Files, Workers, Idle
VARIABLES pending, work, phase, cache, completed
vars == <<pending, work, phase, cache, completed>>
\* An upgrade can leave an earlier release's bytes at the same path.
\* Only "current" matches the digest in the pinned manifest.
Init == /\ pending = Files /\ work = [w \in Workers |-> Idle]
        /\ phase = [w \in Workers |-> "idle"]
        /\ cache \in [Files -> {"missing", "stale", "current"}]
        /\ completed = {}
Take(w,f) == /\ phase[w] = "idle" /\ f \in pending
             /\ pending' = pending \ {f} /\ work' = [work EXCEPT ![w] = f]
             /\ phase' = [phase EXCEPT ![w] = "check"]
             /\ UNCHANGED <<cache,completed>>
Step(w,p) == /\ phase' = [phase EXCEPT ![w] = p]
             /\ UNCHANGED <<pending,work,cache,completed>>
Finish(w) == /\ completed' = completed \cup {work[w]}
             /\ work' = [work EXCEPT ![w] = Idle]
             /\ phase' = [phase EXCEPT ![w] = "idle"] /\ UNCHANGED pending
Read(w) == /\ phase[w] = "check"
           /\ IF cache[work[w]] = "current" THEN Finish(w) /\ UNCHANGED cache
              ELSE Step(w,"download")
WriteTemp(w) == /\ phase[w] = "download" /\ Step(w,"verifiedTemp")
Publish(w) == /\ phase[w] = "verifiedTemp" /\ Finish(w)
              /\ cache' = [cache EXCEPT ![work[w]] = "current"]
Fail(w) == /\ phase[w] \in {"check","download","verifiedTemp"} /\ Step(w,"failed")
Action == \E w \in Workers :
    (\E f \in Files : Take(w,f)) \/ Read(w) \/ WriteTemp(w) \/ Publish(w) \/ Fail(w)
Next == Action \/ (~ENABLED Action /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
Verified == \A f \in completed : cache[f] = "current"
Exclusive == \A w \in Workers : work[w] # Idle =>
    /\ work[w] \notin (pending \cup completed)
    /\ \A v \in Workers \ {w} : work[w] # work[v]
Accounted == Files = pending \cup completed \cup ({work[w] : w \in Workers} \ {Idle})
=============================================================================
