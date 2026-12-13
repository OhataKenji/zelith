--------------------------- MODULE SavedSelection ---------------------------
\* One saved-detail slot downstream of HistoryRow. A and B are distinct
\* saved invocation IDs. A console, diagnostic or missing row has no saved ID.
IDs == {"A", "B"}
NoID == "none"
Values == {"old", "new"}
Empty == "empty"
\* started toggles on each IPC dispatch so properties can observe it even
\* when a reply and its follow-up leave the slot in the loading phase.
VARIABLES id, visible, phase, value, dirty, retired, started
vars == <<id, visible, phase, value, dirty, retired, started>>

Init ==
    /\ id = NoID /\ visible = TRUE
    /\ phase = "idle" /\ value = Empty /\ dirty = FALSE /\ retired = FALSE
    /\ started = FALSE

\* Replacing the slot abandons its read, including on A -> B -> A.
\* One arbitrary retired reply stands for all outstanding retired replies.
Project(selected) ==
    /\ selected # id
    /\ id' = selected /\ UNCHANGED visible
    /\ value' = Empty /\ dirty' = FALSE
    /\ phase' = IF visible /\ selected # NoID THEN "loading" ELSE "idle"
    /\ started' = IF phase' = "loading" THEN ~started ELSE started
    /\ retired' = (retired \/ phase = "loading")

Navigate ==
    /\ visible' = ~visible
    /\ IF visible' /\ id # NoID /\ phase # "loading" /\ (dirty \/ phase = "idle")
          THEN /\ phase' = "loading" /\ dirty' = FALSE
               /\ started' = ~started
          ELSE UNCHANGED <<phase, dirty, started>>
    /\ UNCHANGED <<id, value, retired>>

Read ==
    /\ visible /\ id # NoID /\ phase # "loading"
    /\ phase' = "loading" /\ dirty' = FALSE /\ started' = ~started
    /\ UNCHANGED <<id, visible, value, retired>>

Notify(published) ==
    IF published = NoID \/ published # id THEN UNCHANGED vars
    ELSE IF visible /\ phase # "loading" THEN Read
    ELSE /\ dirty' = TRUE /\ UNCHANGED <<id, visible, phase, value, retired, started>>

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
    /\ UNCHANGED <<id, visible, retired>>

Late ==
    /\ retired /\ retired' = FALSE
    /\ UNCHANGED <<id, visible, phase, value, dirty, started>>

Receive == \E result \in Values \cup {"error"} : Reply(result)
Next == Navigate \/ Read \/ Late \/ Receive \/
        (\E selected \in IDs \cup {NoID} : Project(selected) \/ Notify(selected))
Spec == Init /\ [][Next]_vars /\ WF_vars(Receive)

CacheShape ==
    /\ id \in IDs \cup {NoID}
    /\ phase \in {"idle", "loading", "ready", "failed"}
    /\ value \in Values \cup {Empty}
    /\ (phase = "ready" => value # Empty)
    /\ (phase = "idle" => value = Empty)
    /\ (id = NoID => phase = "idle" /\ ~dirty)
    /\ (visible /\ dirty => phase = "loading")

\* A notification during a read only sets its debt; it cannot initiate a
\* second request. Completion discards the old outcome and serves that debt.
SingleFlight == [][started' # started /\ phase = "loading" /\ id' = id =>
    Receive]_vars
MatchingNoticeQueues == [][\A published \in IDs :
    Notify(published) /\ published = id /\ phase = "loading" =>
        phase' = "loading" /\ dirty' /\ UNCHANGED <<value, retired, started>>]_vars
DirtyReply == [][Receive /\ dirty =>
    UNCHANGED value /\
    IF visible
       THEN phase' = "loading" /\ ~dirty' /\ started' # started
       ELSE phase' # "loading" /\ dirty' /\ UNCHANGED started]_vars
Drain == (visible /\ dirty) ~> (~visible \/ ~dirty)
ReopenDrains == [][Navigate /\ visible' /\ dirty /\ phase # "loading" =>
    phase' = "loading" /\ ~dirty']_vars

FreshSelection == [][id # id' =>
    value' = Empty /\ ~dirty' /\ (phase = "loading" => retired')]_vars
LateSilent == [][retired /\ ~retired' => UNCHANGED <<phase, value, dirty>>]_vars
ReadOnlyWhenVisible == [][started' # started =>
    visible' /\ id' # NoID]_vars
NewValueRequiresReply == [][value' # Empty /\ value' # value =>
    Receive /\ ~dirty /\ id' = id]_vars
=============================================================================
