--------------------------- MODULE SavedSelection ---------------------------
\* One continuously selected saved invocation. Reads eventually succeed.
\* The reader sees only visibility, dirty and whether a read is busy.
\* Freshness and missed delivery are observations for checking, not DB fields.
VARIABLES visible, dirty, reading, fresh, missed
vars == <<visible, dirty, reading, fresh, missed>>

Init ==
    /\ visible = TRUE /\ dirty = TRUE /\ reading = "idle"
    /\ fresh = FALSE /\ missed = FALSE

\* A matching save can go unnoticed. Unrelated saves are stuttering steps.
Save(delivered) ==
    /\ dirty' = (dirty \/ delivered)
    /\ reading' = IF reading = "idle" THEN "idle" ELSE "stale"
    /\ fresh' = FALSE
    /\ missed' = ~delivered
    /\ UNCHANGED visible

\* Returning requests a read even if no notification arrived.
Navigate ==
    /\ visible' = ~visible
    /\ dirty' = (dirty \/ ~visible)
    /\ missed' = (missed /\ visible)
    /\ UNCHANGED <<reading, fresh>>

Start ==
    /\ visible /\ dirty /\ reading = "idle"
    /\ reading' = "fresh" /\ dirty' = FALSE
    /\ UNCHANGED <<visible, fresh, missed>>

Finish ==
    /\ reading # "idle"
    /\ fresh' = IF dirty THEN fresh ELSE reading = "fresh"
    /\ reading' = "idle"
    /\ UNCHANGED <<visible, dirty, missed>>

Commit == Save(TRUE) \/ Save(FALSE)
Next == Commit \/ Navigate \/ Start \/ Finish
Spec == Init /\ [][Next]_vars /\ WF_vars(Start) /\ WF_vars(Finish)

Consistent == (visible /\ ~dirty /\ reading = "idle" /\ ~missed) => fresh
Dispatch == [][reading' = "fresh" /\ reading # "fresh" =>
    visible /\ dirty /\ reading = "idle"]_vars

\* Once saves stop, the final notice or a later return is sufficient.
CatchUp == (<>[](visible /\ ~missed) /\ <>[][~Commit]_vars) => <>[]fresh
=============================================================================
