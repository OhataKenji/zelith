----------------------- MODULE WorkspaceSwitcher -----------------------
\* One press on an enabled workspace entry or the Open workspace button.
\* The toolbar is focusable for region navigation. WebKit may focus the
\* nearest focusable ancestor of a pressed button before dispatching click.
CONSTANT MenuFocusable
VARIABLES phase, expanded
vars == <<phase, expanded>>

Init == /\ phase = "open" /\ expanded = TRUE

Press == /\ phase = "open"
         /\ phase' = "pressed"
         /\ UNCHANGED expanded

\* closeIfOutside runs on focusin. Direct button focus stays inside.
Focus == /\ phase = "pressed"
         /\ phase' = "focused"
         /\ \E target \in {"button", IF MenuFocusable THEN "menu" ELSE "toolbar"} :
               expanded' = (target # "toolbar")

Click == /\ phase \in {"pressed", "focused"}
         /\ phase' = IF expanded THEN "activated" ELSE "missed"
         /\ expanded' = FALSE

\* Outside pointer/focus, Escape or cancellation abandons this gesture.
Dismiss == /\ phase \in {"open", "pressed", "focused"}
           /\ phase' = "dismissed"
           /\ expanded' = FALSE

Done == /\ phase \in {"activated", "missed", "dismissed"}
        /\ UNCHANGED vars

Next == Press \/ Focus \/ Click \/ Dismiss \/ Done
Spec == Init /\ [][Next]_vars
ClickDelivered == phase # "missed"
ClosedAfterAction == phase \in {"activated", "dismissed"} => ~expanded
========================================================================
