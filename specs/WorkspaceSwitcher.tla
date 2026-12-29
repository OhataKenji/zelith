----------------------- MODULE WorkspaceSwitcher -----------------------
\* One press on an enabled workspace entry or the Open workspace button.
\* The toolbar is focusable for region navigation. WebKit may focus the
\* nearest focusable ancestor of a pressed button before dispatching click.
CONSTANT MenuFocusable
VARIABLES phase, expanded, focusTarget
vars == <<phase, expanded, focusTarget>>

Init == /\ phase = "open" /\ expanded = TRUE /\ focusTarget = "summary"

Press == /\ phase = "open"
         /\ phase' = "pressed"
         /\ UNCHANGED <<expanded, focusTarget>>

\* closeIfOutside runs on focusin. Direct button focus stays inside.
Focus == /\ phase = "pressed"
         /\ phase' = "focused"
         /\ focusTarget' \in {"button", IF MenuFocusable THEN "menu" ELSE "toolbar"}
         /\ expanded' = (focusTarget' # "toolbar")

Click == /\ phase \in {"pressed", "focused"}
         /\ phase' = IF expanded THEN "activated" ELSE "missed"
         /\ expanded' = FALSE
         /\ UNCHANGED focusTarget

Escape == /\ expanded /\ focusTarget # "toolbar"
          /\ phase' = "escaped" /\ expanded' = FALSE /\ focusTarget' = "summary"

\* Outside pointer/focus or cancellation abandons this gesture.
Dismiss == /\ phase \in {"open", "pressed", "focused"}
           /\ phase' = "dismissed"
           /\ expanded' = FALSE
         /\ UNCHANGED focusTarget

Done == /\ phase \in {"activated", "missed", "dismissed", "escaped"}
        /\ UNCHANGED vars

Next == Press \/ Focus \/ Click \/ Escape \/ Dismiss \/ Done
Spec == Init /\ [][Next]_vars
ClickDelivered == phase # "missed"
ClosedAfterAction == phase \in {"activated", "dismissed", "escaped"} => ~expanded
EscapeRestoresSummary == phase = "escaped" => focusTarget = "summary"
========================================================================
