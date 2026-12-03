------------------------------ MODULE ViewLifetime ------------------------------
\* ConsoleView acquires its xterm, subscriptions, interval and observers in
\* one synchronous onMount, then retires them on teardown. Browser delivery
\* is an input (e.g. hidden page); ConsoleInput/Output check pending IPC.
\* QueryView independently replaces/clears one serialization-notice timer.
\* A delivery only comes from an uncancelled timer. This is JavaScript's
\* single-thread timer contract, distinct from a stale native IPC callback.
Handles == {"terminal","stream","keys","binary","resize","observer","visibility","interval"}
Tokens == {"first","second"}
VARIABLES kind, phase, resources, visible, refreshed, notice, timer
vars == <<kind,phase,resources,visible,refreshed,notice,timer>>
Init == kind \in {"console","notice"} /\ phase = "new" /\ resources = {} /\ visible \in BOOLEAN /\ refreshed = FALSE
        /\ notice = "none" /\ timer = "none"
Mount == phase = "new" /\ phase' = "mounted" /\ resources' = (IF kind = "console" THEN Handles ELSE {}) /\ refreshed' = FALSE
         /\ UNCHANGED <<visible,notice,timer>>
Visibility(v) == kind = "console" /\ phase = "mounted" /\ visible' = v /\ refreshed' = v
                 /\ UNCHANGED <<phase,resources,notice,timer>>
Show(t) == kind = "notice" /\ phase = "mounted" /\ notice' = t /\ timer' = t /\ UNCHANGED <<phase,resources,visible,refreshed>>
Timeout(t) == phase = "mounted" /\ t = timer /\ notice' = "none" /\ timer' = "none"
              /\ UNCHANGED <<phase,resources,visible,refreshed>>
Destroy == phase = "mounted" /\ phase' = "disposed" /\ resources' = {}
           /\ refreshed' = FALSE /\ notice' = "none" /\ timer' = "none" /\ UNCHANGED visible
Step == Mount \/ Destroy \/ (\E v \in BOOLEAN : Visibility(v))
        \/ (\E t \in Tokens : Show(t) \/ Timeout(t)) \/ (phase = "disposed" /\ UNCHANGED vars)
Next == Step /\ UNCHANGED kind
Spec == Init /\ [][Next]_vars
BoundResources == resources = (IF phase = "mounted" /\ kind = "console" THEN Handles ELSE {})
ActiveNotice == timer = notice /\ (phase # "mounted" => timer = "none")
VisibilityRefresh == refreshed => (phase = "mounted" /\ visible)
Retired == [][phase = "disposed" => UNCHANGED vars]_vars
=============================================================================
