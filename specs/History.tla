------------------------------ MODULE History ------------------------------
EXTENDS Naturals

\* session.ts: loadList. Model one workspace at a time. A and B stand for
\* distinguishable replies. Check the SQL window separately below.
\* A pin is a single palette row, separate from the last successful result.
H == "History"
R == "Recent"
Lists == {H, R}
Results == {"A", "B"}
None == "none"
VARIABLES visible, outstanding, queued, stale, rows, pin, failed
vars == <<visible, outstanding, queued, stale, rows, pin, failed>>
Idle == [s \in Lists |-> 0]
Empty == [s \in Lists |-> None]
Init == /\ visible = FALSE /\ outstanding = Idle /\ queued = {}
        /\ rows = Empty /\ pin = None /\ failed = FALSE /\ stale = {}
Busy == {s \in Lists : outstanding[s] > 0}

\* database.rs: one slot stands for LIMIT 100. A misses the search and
\* B is too short. Each sort picks a different winner among C through F.
Started == [A |-> 6, B |-> 5, C |-> 4, D |-> 3, E |-> 2, F |-> 1]
Duration == [A |-> 6, B |-> 1, C |-> 4, D |-> 5, E |-> 2, F |-> 3]
Window(search, minimum, key, ascending) ==
    LET matches == {i \in DOMAIN Started : (~search \/ i # "A") /\ Duration[i] >= minimum}
        first == {i \in matches : \A j \in matches :
                    IF ascending THEN key[i] <= key[j] ELSE key[i] >= key[j]}
    IN first \cup ({pin} \cap DOMAIN Started)

FilterBeforeLimit ==
    LET pinned == {pin} \ {None}
    IN /\ Window(FALSE, 0, Started, FALSE) = {"A"} \cup pinned
       /\ Window(TRUE, 0, Started, FALSE) = {"B"} \cup pinned
       /\ Window(TRUE, 2, Started, FALSE) = {"C"} \cup pinned
       /\ Window(TRUE, 2, Started, TRUE) = {"F"} \cup pinned
       /\ Window(TRUE, 2, Duration, FALSE) = {"D"} \cup pinned
       /\ Window(TRUE, 2, Duration, TRUE) = {"E"} \cup pinned
       /\ Window(TRUE, 6, Started, FALSE) = pinned

\* A notification may request both lists. Their reads interleave independently.
Request(s) ==
    /\ s = R \/ visible
    /\ IF s \in Busy
       THEN /\ queued' = queued \cup {s} /\ UNCHANGED outstanding
       ELSE /\ outstanding' = [outstanding EXCEPT ![s] = @ + 1] /\ UNCHANGED queued
    /\ UNCHANGED <<visible, stale, rows, pin, failed>>

\* setInvocationFilter and setPage replace only the History reader. Retired
\* replies are indistinguishable, so keep one representative per list.
Replace(show, p) ==
    /\ failed' = FALSE
    /\ visible' = show /\ pin' = p
    /\ stale' = stale \cup (Busy \cap {H})
    /\ outstanding' = [outstanding EXCEPT ![H] = IF show THEN 1 ELSE 0]
    /\ queued' = queued \ {H}
    /\ UNCHANGED rows
Filter == Replace(visible, pin)
Navigate == Replace(~visible, pin)
\* A palette row replaces the pin. An ID-only lookup clears it.
Open(p) == Replace(TRUE, p)
Reopen == Filter \/ Navigate \/ (\E p \in Results \cup {None} : Open(p))
SwitchWorkspace == /\ visible' = FALSE /\ outstanding' = Idle /\ queued' = {}
                   /\ rows' = Empty /\ pin' = None /\ failed' = FALSE
                   /\ stale' = stale \cup Busy
Late(s) ==
    /\ s \in stale /\ stale' = stale \ {s}
    /\ UNCHANGED <<visible, outstanding, queued, rows, pin, failed>>

\* A changed selection missing from the reply needs one more read.
\* This retry also serves any queued notification. Diagnostics are
\* independent of the saved result and modeled in DiagnosticRetention.
Reply(s, result) ==
    /\ s \in Busy
    /\ failed' = IF s # H \/ result = "retry" THEN failed ELSE result = "error"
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
EmptyMessage == visible /\ ~failed /\ rows[H] = None /\ pin = None
HistoryFailure == [][Reply(H, "error") =>
    (visible' /\ failed' /\ ~EmptyMessage' /\ UNCHANGED <<rows, pin>>)]_vars
SingleFlight == outstanding \in [Lists -> 0..1]
Accounting == queued \subseteq Busy /\ (H \in Busy => visible)
FollowUp == \A s \in Lists : (s \in queued) ~> (s \notin queued)
ServeQueued == [][\A s \in queued : Complete(s) => s \in Busy']_vars

Slot(s) == <<outstanding[s], s \in queued, rows[s], s \in stale>>
Restart == [][/\ Reopen => ((H \in Busy') = visible' /\ H \notin queued'
                            /\ (H \in Busy => H \in stale'))
              /\ Reply(H, "retry") => H \in Busy'
              /\ SwitchWorkspace => (rows' = Empty /\ pin' = None /\ Busy \subseteq stale')]_vars
Independent == [][/\ Reopen => UNCHANGED Slot(R)
                  /\ \A s \in Lists :
                       (Request(s) \/ Complete(s) \/ (s = H /\ Reply(H, "retry"))) =>
                         UNCHANGED Slot(IF s = H THEN R ELSE H)]_vars
StaleSilent == [][(\E s \in Lists : Late(s)) =>
                   UNCHANGED <<visible, outstanding, queued, rows, pin, failed>>]_vars
KeepSaved == [][/\ (Filter \/ Navigate \/ Reply(H, "retry")) => UNCHANGED <<rows, pin>>
                /\ \A s \in Lists : (Request(s) \/ Reply(s, "error")) => UNCHANGED <<rows, pin>>
                /\ \A p \in Results \cup {None} : Open(p) => (pin' = p /\ UNCHANGED rows)]_vars
Publish == [][\A s \in Lists, v \in Results : Reply(s, v) =>
                (rows'[s] = v /\ pin' = IF s = H THEN None ELSE pin)]_vars
=============================================================================
