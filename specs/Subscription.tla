---------------------------- MODULE Subscription ---------------------------
\* One mount. An unresolved listen() can hand back its cleanup function
\* AFTER unmount; that function must be invoked, not registered. The startup
\* span settles once, when the first attempt reaches a terminal phase, and
\* keeps that outcome across retries and push recovery.
VARIABLES phase, live, installed, span
vars == <<phase, live, installed, span>>
Init == /\ phase = "new" /\ live = TRUE /\ installed = {} /\ span = "open"
InitCall == /\ live /\ phase \in {"new","listenFailed"} /\ phase' = "history"
            /\ UNCHANGED <<live, installed, span>>
Listen(which, next) ==
    /\ phase = which
    /\ phase' = IF live THEN next ELSE "disposed"
    /\ installed' = IF live THEN installed \cup {which} ELSE installed
    /\ span' = IF /\ span = "open" /\ phase' = "disposed" THEN "ok" ELSE span
    /\ UNCHANGED live
ListenFailed == /\ phase \in {"history","state"} /\ installed' = {}
                /\ phase' = IF live THEN "listenFailed" ELSE "disposed"
                /\ span' = IF span = "open"
                           THEN IF phase' = "listenFailed" THEN "failed" ELSE "ok"
                           ELSE span
                /\ UNCHANGED live
ReadSnapshot == /\ phase = "snapshot" /\ phase' \in {"ready","snapshotFailed"}
                /\ span' = IF span = "open"
                           THEN IF phase' = "ready" THEN "ok" ELSE "failed"
                           ELSE span
                /\ UNCHANGED <<live, installed>>
RetrySnapshot == /\ live /\ phase = "snapshotFailed" /\ phase' = "snapshot"
                 /\ UNCHANGED <<live, installed, span>>
RecoverByPush == /\ live /\ phase = "snapshotFailed" /\ phase' = "ready"
                 /\ UNCHANGED <<live, installed, span>>
Dispose == /\ live /\ live' = FALSE /\ installed' = {}
           /\ phase' = IF phase \in {"history","state"} THEN phase ELSE "disposed"
           /\ span' = IF /\ span = "open" /\ phase' = "disposed" THEN "ok" ELSE span
Quiet == /\ phase \in {"ready","snapshotFailed","disposed"} /\ UNCHANGED vars
Next == InitCall \/ Listen("history","state") \/ Listen("state","snapshot") \/
        ListenFailed \/ ReadSnapshot \/ RetrySnapshot \/ RecoverByPush \/ Dispose \/ Quiet
Spec == Init /\ [][Next]_vars
Ordered == "state" \in installed => "history" \in installed
SnapshotAfterListeners == phase = "snapshot" => installed = {"history","state"}
UnmountClean == ~live => installed = {}
NoLateFetch == ~live => phase # "snapshot"
SpanOpen == span = "open" => phase \in {"new","history","state","snapshot"}
FirstOutcome == [][span = "open" =>
    CASE phase' \in {"listenFailed","snapshotFailed"} -> span' = "failed"
      [] phase' \in {"ready","disposed"} -> span' = "ok"
      [] OTHER -> span' = "open"]_vars
StableOutcome == [][span # "open" => UNCHANGED span]_vars
=============================================================================
