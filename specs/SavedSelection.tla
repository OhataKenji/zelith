--------------------------- MODULE SavedSelection ---------------------------
\* session.ts, downstream of invocationRows (owner collisions and ordering
\* belong to HistoryRow). Two selected IDs in one workspace with core loaded;
\* a selection can claim the first saved row or open an off-list ID directly.
\* Only the selected row is stored. "savedConsole" is in history but its
\* console wins; "live" is not the actual history record, even if non-console.
\* "saved" includes records with an attached non-console execution.
Kinds == {"detail"}
Rows == {"missing", "live", "diagnostic", "savedConsole", "saved"}
LogValues == {"pending", "incomplete", "settled"}
Empty == [k \in Kinds |-> "none"]
Phases(p) == [k \in Kinds |-> p]
VARIABLES id, row, onPage, phase, cache, retired, historyTick, wrapper, queued
vars == <<id, row, onPage, phase, cache, retired, historyTick, wrapper, queued>>
Readable(r) == r \in {"saved", "missing"}
Eligible == onPage /\ Readable(row)
Loading == {k \in Kinds : phase[k] = "loading"}
Init == /\ id = "A" /\ row = "missing" /\ onPage = TRUE
        /\ phase = Phases("empty") /\ cache = Empty /\ retired = {}
        /\ historyTick = FALSE /\ wrapper = FALSE /\ queued = FALSE

\* retired coalesces all orphaned requests of each kind. One arbitrary
\* late success/rejection is representative: neither can publish through
\* the new wrapper. The toggle observes replacement, NOT identity equality
\* across time (A -> B -> A never revives a retired job).
Replace(values, start) ==
    /\ wrapper' = ~wrapper /\ retired' = retired \cup Loading
    /\ queued' = FALSE
    /\ cache' = values
    /\ phase' = [k \in Kinds |-> IF start THEN "loading"
                                 ELSE IF values[k] = "none" THEN "empty" ELSE "ready"]
Ensure ==
    /\ phase' = [k \in Kinds |-> IF phase[k] = "empty" THEN "loading" ELSE phase[k]]
    /\ UNCHANGED <<cache, retired, wrapper, queued>>
Select(r) ==
    /\ id' = IF id = "A" THEN "B" ELSE "A"
    /\ onPage' = TRUE /\ row' = r /\ Replace(Empty, Readable(r))
    /\ UNCHANGED historyTick
Navigate ==
    /\ onPage' = ~onPage /\ UNCHANGED <<id, row, historyTick>>
    /\ IF onPage' /\ Readable(row) THEN Ensure
       ELSE UNCHANGED <<cache, phase, retired, wrapper, queued>>

\* Push models an eligibility change without a changed selected history
\* record (e.g. a console attaches or a diagnostic wins). A successful list
\* reply additionally observes JSON record change or a ready detail/record
\* mismatch. Those comparisons are abstract input predicates, not clocks.
\* A store error that only updates diagnostics takes the Push path. List
\* queuing and workspace disposal are outside this instance.
AwaitingEvents == cache["detail"] \in {"pending", "incomplete"} \/
                  (phase["detail"] = "loading" /\ cache["detail"] = "none")
NotifyAbsent ==
    /\ Eligible /\ row = "missing"
    /\ phase["detail"] = "loading" /\ cache["detail"] = "none"
    /\ queued' = TRUE
    /\ UNCHANGED <<id, onPage, row, historyTick, phase, cache, retired, wrapper>>
Update(r, reason) ==
    /\ row' = r /\ UNCHANGED <<id, onPage>>
    /\ historyTick' = IF reason # "push" THEN ~historyTick ELSE historyTick
    /\ (reason = "absent" => r \notin {"saved", "savedConsole"})
    /\ (reason = "mismatch" => phase["detail"] = "ready")
    /\ LET eligible == onPage /\ Readable(r)
           refresh == reason \in {"changed", "mismatch"} \/
                      (phase["detail"] # "failed" /\
                       ((reason = "unchangedPresent" /\ AwaitingEvents) \/
                        (reason = "absent" /\ cache["detail"] \in {"pending", "incomplete"})))
       IN IF Eligible /\ ~eligible THEN Replace(Empty, FALSE)
          ELSE IF refresh /\ (~onPage \/ ~queued)
               THEN Replace(IF onPage THEN cache ELSE Empty, eligible)
          ELSE IF ~Eligible /\ eligible THEN Ensure
          ELSE UNCHANGED <<cache, phase, retired, wrapper, queued>>

\* Manual per-tab retry/reload. Re-selecting the same ID retries only the
\* failed slots; it does not replace the wrapper. Returning to History
\* starts empty slots, not failed ones.
Read(k) ==
    /\ Eligible /\ k \notin Loading
    /\ phase' = [phase EXCEPT ![k] = "loading"]
    /\ UNCHANGED <<cache, retired, id, row, onPage, wrapper, historyTick, queued>>
\* Explicitly opening the same ID can retry a failed read.
Reselect ==
    /\ Readable(row) /\ onPage' = TRUE
    /\ phase' = [k \in Kinds |-> IF phase[k] \in {"failed", "empty"}
                                 THEN "loading" ELSE phase[k]]
    /\ UNCHANGED <<cache, retired, id, row, wrapper, historyTick, queued>>

Reply(k,v) ==
    /\ k \in Loading
    /\ queued' = FALSE
    /\ IF queued /\ Eligible THEN UNCHANGED <<phase, cache>>
       ELSE /\ phase' = [phase EXCEPT ![k] =
                 IF ~Eligible THEN (IF cache[k] = "none" THEN "empty" ELSE "ready")
                 ELSE IF v = "error" THEN "failed" ELSE "ready"]
            /\ cache' = IF Eligible /\ v # "error" THEN [cache EXCEPT ![k] = v] ELSE cache
    /\ UNCHANGED <<id, row, onPage, retired, wrapper, historyTick>>
Late(k) ==
    /\ k \in retired /\ retired' = retired \ {k}
    /\ UNCHANGED <<id, row, onPage, cache, phase, wrapper, historyTick, queued>>
Next == Navigate \/ Reselect \/ NotifyAbsent \/ (\E r \in Rows : Select(r)) \/
        (\E r \in Rows, why \in {"push","changed","mismatch","unchangedPresent","absent"} :
            Update(r,why)) \/
        (\E k \in Kinds : Read(k) \/ Late(k) \/
          (\E v \in (IF k = "detail" THEN LogValues ELSE {"profile"}) \cup {"error"} :
            Reply(k,v)))
Spec == Init /\ [][Next]_vars

ReopenRetries == [][Reselect /\ ~onPage /\ phase["detail"] = "failed" =>
                    phase'["detail"] = "loading"]_vars
CacheShape == \A k \in Kinds : (phase[k] = "ready" => cache[k] # "none") /\
                               (phase[k] = "empty" => cache[k] = "none")
LateSilent == [][retired \ retired' # {} => UNCHANGED <<cache, phase>>]_vars
FreshSelection == [][id # id' => cache' = Empty /\
                     phase' = Phases(IF Readable(row') THEN "loading" ELSE "empty")]_vars
LoseEligibility == [][Eligible /\ onPage' /\ ~Readable(row') =>
                      cache' = Empty /\ phase' = Phases("empty") /\ wrapper' # wrapper]_vars
RetainedRefresh == [][id' = id /\ Eligible /\ row' = "saved" /\ wrapper' # wrapper =>
                      cache' = cache /\ phase' = Phases("loading")]_vars
RetireBoth == [][wrapper' # wrapper => Loading \subseteq retired']_vars
StartOnlyEligible == [][\A k \in Kinds : phase[k] # "loading" /\ phase'[k] = "loading" =>
                        onPage' /\ Readable(row')]_vars
FailureKeepsValue == [][\A k \in Loading : phase'[k] = "failed" =>
                        cache'[k] = cache[k]]_vars
HistoryDuringReceipt ==
    [][historyTick' # historyTick /\ Eligible /\ row' = "saved" /\
       phase["detail"] # "failed" /\ AwaitingEvents /\ ~queued => wrapper' # wrapper]_vars
NewValueRequiresRead ==
    [][\A k \in Kinds : cache'[k] # "none" /\ cache'[k] # cache[k] =>
       Eligible /\ k \in Loading /\ phase'[k] = "ready" /\
       \A other \in Kinds \ {k} : cache'[other] = cache[other] /\ phase'[other] = phase[other]]_vars
=============================================================================
