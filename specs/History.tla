------------------------------ MODULE History ------------------------------
EXTENDS Naturals

\* session.ts: loadList. Model one workspace at a time. Rows are two
\* distinguishable saved results, independent of SQL and row projection.
\* A pin is a single palette row, separate from the last successful result.
H == "History"
R == "Recent"
Lists == {H, R}
Results == {"A", "B"}
None == "none"
VARIABLES visible, outstanding, queued, stale, rows, pin, failed, summary
vars == <<visible, outstanding, queued, stale, rows, pin, failed, summary>>
Idle == [s \in Lists |-> 0]
Empty == [s \in Lists |-> None]
Init == /\ visible = FALSE /\ outstanding = Idle /\ queued = {}
        /\ rows = Empty /\ pin = None /\ failed = FALSE /\ stale = {}
        /\ summary = None
Busy == {s \in Lists : outstanding[s] > 0}

\* A notification may request both lists. Their reads interleave independently.
Request(s) ==
    /\ s = R \/ visible
    /\ IF s \in Busy
       THEN /\ queued' = queued \cup {s} /\ UNCHANGED outstanding
       ELSE /\ outstanding' = [outstanding EXCEPT ![s] = @ + 1] /\ UNCHANGED queued
    /\ failed' = IF s = H /\ s \notin Busy THEN FALSE ELSE failed
    /\ UNCHANGED <<visible, stale, rows, pin, summary>>

\* setInvocationFilter and present replace only the History reader. Retired
\* replies are indistinguishable, so keep one representative per list.
Replace(show, p, currentRows) ==
    /\ failed' = FALSE /\ summary' = None
    /\ visible' = show /\ pin' = p
    /\ stale' = stale \cup (Busy \cap {H})
    /\ outstanding' = [outstanding EXCEPT ![H] = IF show THEN 1 ELSE 0]
    /\ queued' = queued \ {H}
    /\ rows' = [rows EXCEPT ![H] = currentRows]
Filter(keep) == Replace(visible, IF keep THEN pin ELSE None, rows[H])
\* Changing scope drops saved results. A palette selection may supply a new pin.
ChangeScope(p) == Replace(TRUE, p, None)
Navigate == Replace(~visible, pin, rows[H])
\* A palette row replaces the pin. An ID-only lookup clears it.
Open(p) == Replace(TRUE, p, rows[H])
Reopen == (\E keep \in BOOLEAN : Filter(keep)) \/ Navigate \/
          (\E p \in Results \cup {None} : Open(p) \/ ChangeScope(p))
SwitchWorkspace == /\ visible' = FALSE /\ outstanding' = Idle /\ queued' = {}
                   /\ rows' = Empty /\ pin' = None /\ failed' = FALSE
                   /\ summary' = None
                   /\ stale' = stale \cup Busy
Late(s) ==
    /\ s \in stale /\ stale' = stale \ {s}
    /\ UNCHANGED <<visible, outstanding, queued, rows, pin, failed, summary>>

\* A changed selection missing from the reply needs one more read.
\* Observe the loop after it returns or starts a follow-up. A queued read
\* clears the transient error published just before it starts. Diagnostics are
\* independent of the saved result and modeled in DiagnosticRetention.
Reply(s, result) ==
    /\ s \in Busy
    /\ summary' = IF s = R \/ result = "retry" THEN summary
                  ELSE IF result = "error" THEN None ELSE result
    /\ failed' = IF s # H THEN failed ELSE result = "error" /\ s \notin queued
    /\ outstanding' = [outstanding EXCEPT ![s] =
           IF s \in queued \/ result = "retry" THEN 1 ELSE 0]
    /\ queued' = queued \ {s}
    /\ IF result \in Results
       THEN /\ rows' = [rows EXCEPT ![s] = result]
            /\ pin' = IF s = H THEN None ELSE pin
       ELSE UNCHANGED <<rows, pin>>
    /\ UNCHANGED <<visible, stale>>
Complete(s) == \E v \in Results \cup {"error"} : Reply(s, v)
Next == Reopen \/ SwitchWorkspace \/ Reply(H, "retry")
        \/ (\E s \in Lists : Request(s) \/ Complete(s) \/ Late(s))
Spec == Init /\ [][Next]_vars /\ (\A s \in Lists : WF_vars(Complete(s)))

\* The main pane must not report an empty history after a failed lookup.
EmptyMessage == visible /\ H \notin Busy /\ ~failed /\ rows[H] = None /\ pin = None
HistoryFailure == [][Reply(H, "error") =>
    (visible' /\ (failed' = (H \notin queued)) /\ ~EmptyMessage' /\ UNCHANGED <<rows, pin>>)]_vars
RetryClearsError == H \in Busy => ~failed
SingleFlight == outstanding \in [Lists -> 0..1]
Accounting == queued \subseteq Busy /\ (H \in Busy => visible)
FollowUp == \A s \in Lists : (s \in queued) ~> (s \notin queued)
ServeQueued == [][\A s \in queued : Complete(s) => s \in Busy']_vars

Slot(s) == <<outstanding[s], s \in queued, rows[s], s \in stale>>
Restart == [][/\ Reopen => ((H \in Busy') = visible' /\ H \notin queued'
                            /\ (H \in Busy => H \in stale'))
              /\ \A p \in Results \cup {None} : ChangeScope(p) => (rows'[H] = None /\ pin' = p)
              /\ Reply(H, "retry") => H \in Busy'
              /\ SwitchWorkspace => (rows' = Empty /\ pin' = None /\ Busy \subseteq stale')]_vars
Independent == [][/\ Reopen => UNCHANGED Slot(R)
                  /\ \A s \in Lists :
                       (Request(s) \/ Complete(s) \/ (s = H /\ Reply(H, "retry"))) =>
                         UNCHANGED Slot(IF s = H THEN R ELSE H)]_vars
StaleSilent == [][(\E s \in Lists : Late(s)) =>
                   UNCHANGED <<visible, outstanding, queued, rows, pin, failed, summary>>]_vars
KeepSaved == [][/\ (Filter(TRUE) \/ Navigate \/ Reply(H, "retry")) => UNCHANGED <<rows, pin>>
                /\ Filter(FALSE) => (pin' = None /\ UNCHANGED rows)
                /\ \A s \in Lists : (Request(s) \/ Reply(s, "error")) => UNCHANGED <<rows, pin>>
                /\ \A p \in Results \cup {None} : Open(p) => (pin' = p /\ UNCHANGED rows)]_vars
Publish == [][\A s \in Lists, v \in Results : Reply(s, v) =>
                (rows'[s] = v /\ pin' = IF s = H THEN None ELSE pin)]_vars

\* A result token names one snapshot, including both the limited list and
\* its full-period summary. Old rows can survive an error or filter change.
Cards == IF visible /\ H \notin Busy THEN summary ELSE None
CurrentSummary == Cards = IF visible /\ H \notin Busy /\ ~failed THEN rows[H] ELSE None
=============================================================================
