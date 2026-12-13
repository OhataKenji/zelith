--------------------------- MODULE SavedSelection ---------------------------
\* One saved-detail slot downstream of HistoryRow. A and B are distinct
\* saved invocation IDs. A console, diagnostic or missing row has no saved ID.
IDs == {"A", "B"}
NoID == "none"
Values == {"old", "new"}
Empty == "empty"
\* Observers, not reader state: started toggles on each dispatch and notice
\* records each delivered input (with a toggle to distinguish repeats).
VARIABLES id, visible, phase, value, dirty, retired, started, notice
slot == <<id, visible, phase, value, dirty, retired, started>>
vars == <<slot, notice>>

Init ==
    /\ id = NoID /\ visible = TRUE
    /\ phase = "idle" /\ value = Empty /\ dirty = FALSE /\ retired = FALSE
    /\ started = FALSE /\ notice = <<NoID, FALSE>>

\* Replacing the slot abandons its read, including on A -> B -> A.
\* One arbitrary retired reply stands for all outstanding retired replies.
Project(selected) ==
    /\ selected # id
    /\ id' = selected /\ UNCHANGED <<visible, notice>>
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
    /\ UNCHANGED <<id, value, retired, notice>>

StartRead ==
    /\ visible /\ id # NoID /\ phase # "loading"
    /\ phase' = "loading" /\ dirty' = FALSE /\ started' = ~started
    /\ UNCHANGED <<id, visible, value, retired>>

Read == StartRead /\ UNCHANGED notice

Notify(published) ==
    /\ notice' = <<published, ~notice[2]>>
    /\ IF published = NoID \/ published # id THEN UNCHANGED slot
       ELSE IF visible /\ phase # "loading" THEN StartRead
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
    /\ UNCHANGED <<id, visible, retired, notice>>

Late ==
    /\ retired /\ retired' = FALSE
    /\ UNCHANGED <<id, visible, phase, value, dirty, started, notice>>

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
NoticeRouting == [][notice' # notice =>
    IF notice'[1] = NoID \/ notice'[1] # id THEN UNCHANGED slot
    ELSE IF ~visible \/ phase = "loading"
         THEN dirty' /\ UNCHANGED <<id, visible, phase, value, retired, started>>
         ELSE phase' = "loading" /\ ~dirty' /\ started' # started /\
              UNCHANGED <<id, visible, value, retired>>]_vars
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
