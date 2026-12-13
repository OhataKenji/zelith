------------------------------- MODULE Capture -------------------------------
EXTENDS Naturals
\* terminal.rs and runner.rs: one capture and its invocation's completion.
\* Start at thread creation. Flip readBit on consumption and logBit on
\* successful storage so discards are visible. Interrupted reads and retries
\* before the drain are stutters. No clock, syscall success or panic model.
VARIABLES owner, handle, joins, done, draining, result, exited, failed, saveFailed,
          readBit, logBit, childLive, observed, completion
vars == <<owner, handle, joins, done, draining, result, exited, failed, saveFailed,
          readBit, logBit, childLive, observed, completion>>
worker == <<draining, result, exited, failed, saveFailed, readBit, logBit>>
capture == <<owner, handle, joins, done>>
child == <<childLive, observed>>

Init == /\ owner = "open" /\ handle = "some" /\ joins = 0 /\ done = FALSE
        /\ draining = FALSE /\ result = "reading" /\ exited = FALSE
        /\ failed = FALSE /\ saveFailed = FALSE /\ readBit = FALSE /\ logBit = FALSE
        /\ childLive = TRUE /\ observed = FALSE /\ completion = "pending"

\* Either finish or Drop::drop stores done. Neither decides the result.
\* The Option can be taken before OR after the reader returns. "joining"
\* denotes None in the field and a handle local to the in-flight call.
Begin(call) == /\ owner \in {"open", "returned"} /\ owner' = call /\ done' = TRUE
               /\ UNCHANGED <<handle, joins, worker, child>>
InCall == owner \in {"finish", "drop"}
Take == /\ InCall /\ handle = "some" /\ handle' = "joining"
        /\ UNCHANGED <<owner, joins, done, worker, child>>
ReturnTo == IF owner = "drop" THEN "dropped" ELSE "returned"
Join == /\ InCall /\ handle = "joining" /\ exited
        /\ handle' = "none" /\ joins' = joins + 1 /\ owner' = ReturnTo
        /\ UNCHANGED <<done, worker, child>>
Empty == /\ InCall /\ handle = "none" /\ owner' = ReturnTo
         /\ UNCHANGED <<handle, joins, done, worker, child>>

\* Only the worker's acquire load starts its drain interval. Data can still
\* be written during that interval. WouldBlock then stops immediately; the
\* elapsed-time test can stop even a continuously readable PTY. Neither
\* exit requires the child (or a descendant retaining the slave) to close it.
ObserveDone == /\ result = "reading" /\ done /\ ~draining /\ draining' = TRUE
               /\ UNCHANGED <<result, exited, failed, saveFailed, readBit, logBit, capture, child>>
Read == /\ result = "reading" /\ readBit' = ~readBit
        /\ logBit' = IF saveFailed THEN logBit ELSE ~logBit
        /\ UNCHANGED <<draining, result, exited, failed, saveFailed, capture, child>>
SaveFailure == /\ result = "reading" /\ ~saveFailed /\ saveFailed' = TRUE
               /\ readBit' = ~readBit
               /\ UNCHANGED <<draining, result, exited, failed, logBit, capture, child>>
EndRead == /\ result = "reading"
           /\ result' \in ({"eof", "eio", "readError"} \cup
                          (IF draining THEN {"wouldBlock", "deadline"} ELSE {}))
           /\ UNCHANGED <<draining, exited, failed, saveFailed, readBit, logBit, capture, child>>
\* Only a read error is published to the process observer; a save failure
\* stays local to the drain and its finish result.
PublishReturn == /\ result # "reading" /\ ~exited /\ exited' = TRUE
                 /\ failed' = (result = "readError")
                 /\ UNCHANGED <<draining, result, saveFailed, readBit, logBit, capture, child>>

\* runner.rs: poll_child can take the failure flag while try_wait still
\* reports a live child. Observing it does not imply successful termination.
PollReadFailure == /\ owner = "open" /\ childLive /\ failed
                   /\ observed' = TRUE /\ failed' = FALSE
                   /\ UNCHANGED <<childLive, capture, draining, result, exited, saveFailed,
                                 readBit, logBit>>
ChildExit == /\ childLive /\ childLive' = FALSE /\ UNCHANGED <<observed, capture, worker>>

\* The runner retains diagnostics and releases the slot after finish.
\* Publication is attempted before warning I/O; the warning may never return.
Advance(from, to) == /\ completion = from /\ completion' = to
                     /\ UNCHANGED <<capture, worker, child>>
Release == owner = "returned" /\ Advance("pending", "released")
Publish == Advance("released", "published")
Warn == (saveFailed \/ result = "readError") /\ Advance("published", "warning")

Next == \/ /\ (Begin("finish") \/ Begin("drop") \/ Take \/ Join \/ Empty
               \/ ObserveDone \/ Read \/ SaveFailure \/ EndRead \/ PublishReturn
               \/ PollReadFailure \/ ChildExit)
           /\ UNCHANGED completion
        \/ Release \/ Publish \/ Warn
        \/ (owner = "dropped" /\ UNCHANGED vars)
\* Safety only: no scheduling, elapsed-time or I/O progress assumption.
Spec == Init /\ [][Next]_vars

SingleJoin == /\ joins \in 0..1 /\ (joins = 1 => exited)
              /\ (owner \in {"returned", "dropped"} => joins = 1)
DrainRequiresRequest == /\ (draining => done)
                        /\ (result \in {"wouldBlock", "deadline"} => draining)
FailureVisible == /\ (failed = (exited /\ result = "readError" /\ ~observed))
                  /\ ((owner = "open" /\ childLive /\ failed) =>
                      ENABLED (Next /\ observed' /\ ~failed'))
ReadFailureOnly == [][~observed /\ observed' => failed /\ ~failed']_vars
DiscardKeepsDraining == (saveFailed /\ result = "reading") =>
                        ENABLED (Next /\ readBit' # readBit /\ UNCHANGED logBit)
ReaderEndsCapture == exited => result \in {"eof", "eio", "readError", "wouldBlock", "deadline"}
SaveFailureIsLocal == [][~saveFailed /\ saveFailed' => UNCHANGED <<result, exited, failed, child>>]_vars
LogSealed == [][(joins = 1 \/ saveFailed \/ (exited /\ result = "readError")) => UNCHANGED logBit]_vars
RequestOnly == [][~done /\ done' => UNCHANGED worker]_vars
CompletionIndependentOfWarning ==
    /\ (owner = "returned" /\ completion = "pending" =>
        ENABLED (Next /\ completion' = "released"))
    /\ (completion = "released" => ENABLED (Next /\ completion' = "published"))
CompletionOrder ==
    [][completion' # completion =>
       \/ (completion = "pending" /\ owner = "returned" /\ completion' = "released")
       \/ (completion = "released" /\ completion' = "published")
       \/ (completion = "published" /\ completion' = "warning")]_vars
=============================================================================
