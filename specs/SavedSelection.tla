--------------------------- MODULE SavedSelection ---------------------------
\* One saved-detail slot downstream of HistoryRow. Keys include the owner
\* workspace: A and B reuse the same invocation ID, C differs by ID.
\* A console, diagnostic or missing row projects to NoOwner.
Keys == {"A", "B", "C"}
NoOwner == "none"
Values == {"old", "new"}
Empty == "empty"
\* started toggles on each IPC dispatch so properties can observe it even
\* when a reply and its follow-up leave the slot in the loading phase.
VARIABLES owner, visible, phase, value, dirty, retired, started
vars == <<owner, visible, phase, value, dirty, retired, started>>

Init ==
    /\ owner = NoOwner /\ visible = TRUE
    /\ phase = "idle" /\ value = Empty /\ dirty = FALSE /\ retired = FALSE
    /\ started = FALSE

\* Replacing the slot abandons its read, including on A -> B -> A.
\* One arbitrary retired reply stands for all outstanding retired replies.
Project(key) ==
    /\ key # owner
    /\ owner' = key /\ UNCHANGED visible
    /\ value' = Empty /\ dirty' = FALSE
    /\ phase' = IF visible /\ key # NoOwner THEN "loading" ELSE "idle"
    /\ started' = IF phase' = "loading" THEN ~started ELSE started
    /\ retired' = (retired \/ phase = "loading")

Navigate ==
    /\ visible' = ~visible
    /\ IF visible' /\ owner # NoOwner /\ phase # "loading" /\ (dirty \/ phase = "idle")
          THEN /\ phase' = "loading" /\ dirty' = FALSE
               /\ started' = ~started
          ELSE UNCHANGED <<phase, dirty, started>>
    /\ UNCHANGED <<owner, value, retired>>

Read ==
    /\ visible /\ owner # NoOwner /\ phase # "loading"
    /\ phase' = "loading" /\ dirty' = FALSE /\ started' = ~started
    /\ UNCHANGED <<owner, visible, value, retired>>

Notify(key) ==
    IF key = NoOwner \/ key # owner THEN UNCHANGED vars
    ELSE IF visible /\ phase # "loading" THEN Read
    ELSE /\ dirty' = TRUE /\ UNCHANGED <<owner, visible, phase, value, retired, started>>

Reply(result) ==
    /\ phase = "loading"
    /\ IF dirty THEN
          /\ UNCHANGED value
          /\ IF visible
                THEN /\ phase' = "loading" /\ dirty' = FALSE /\ started' = ~started
                ELSE /\ phase' = IF value = Empty THEN "idle" ELSE "ready"
                     /\ dirty' = TRUE
                     /\ UNCHANGED started
       ELSE
          /\ dirty' = FALSE
          /\ IF result = "error" THEN /\ phase' = "failed" /\ UNCHANGED value
                ELSE /\ phase' = "ready" /\ value' = result
          /\ UNCHANGED started
    /\ UNCHANGED <<owner, visible, retired>>

Late ==
    /\ retired /\ retired' = FALSE
    /\ UNCHANGED <<owner, visible, phase, value, dirty, started>>

Receive == \E result \in Values \cup {"error"} : Reply(result)
Next == Navigate \/ Read \/ Late \/ Receive \/
        (\E key \in Keys \cup {NoOwner} : Project(key) \/ Notify(key))
Spec == Init /\ [][Next]_vars /\ WF_vars(Receive)

CacheShape ==
    /\ owner \in Keys \cup {NoOwner}
    /\ phase \in {"idle", "loading", "ready", "failed"}
    /\ value \in Values \cup {Empty}
    /\ (phase = "ready" => value # Empty)
    /\ (phase = "idle" => value = Empty)
    /\ (owner = NoOwner => phase = "idle" /\ ~dirty)
    /\ (visible /\ dirty => phase = "loading")

\* A notification during a read only sets its debt; it cannot initiate a
\* second request. Completion discards the old outcome and serves that debt.
SingleFlight == [][started' # started /\ phase = "loading" /\ owner' = owner =>
    Receive]_vars
MatchingNoticeQueues == [][\A key \in Keys :
    Notify(key) /\ key = owner /\ phase = "loading" =>
        phase' = "loading" /\ dirty' /\ UNCHANGED <<value, retired, started>>]_vars
DirtyReply == [][Receive /\ dirty =>
    UNCHANGED value /\
    IF visible
       THEN phase' = "loading" /\ ~dirty' /\ started' # started
       ELSE phase' # "loading" /\ dirty' /\ UNCHANGED started]_vars
Drain == (visible /\ dirty) ~> (~visible \/ ~dirty)
ReopenDrains == [][Navigate /\ visible' /\ dirty /\ phase # "loading" =>
    phase' = "loading" /\ ~dirty']_vars

FreshOwner == [][owner # owner' =>
    value' = Empty /\ ~dirty' /\ (phase = "loading" => retired')]_vars
LateSilent == [][retired /\ ~retired' => UNCHANGED <<phase, value, dirty>>]_vars
ReadOnlyWhenVisible == [][started' # started =>
    visible' /\ owner' # NoOwner]_vars
NewValueRequiresReply == [][value' # Empty /\ value' # value =>
    Receive /\ ~dirty /\ owner' = owner]_vars
=============================================================================
