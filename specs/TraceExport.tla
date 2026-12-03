---- MODULE TraceExport ----
\* init is called once during app setup. SDK buffering is opaque. A shutdown
\* request has a deadline; requesting it does not guarantee trace delivery.
VARIABLES phase, debug, valid, installed, requested
vars == <<phase, debug, valid, installed, requested>>
Init == /\ phase = "setup" /\ debug \in BOOLEAN /\ valid \in BOOLEAN
        /\ installed = FALSE /\ requested = FALSE
Setup(ok) == /\ phase = "setup" /\ phase' = "running"
             /\ installed' = (debug /\ valid /\ ok)
             /\ UNCHANGED <<debug, valid, requested>>
Exit == /\ phase = "running" /\ phase' = "exited" /\ requested' = installed
        /\ UNCHANGED <<debug, valid, installed>>
Next == \/ \E ok \in BOOLEAN : Setup(ok)
        \/ Exit \/ (phase = "exited" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK == /\ phase \in {"setup","running","exited"}
          /\ {debug, valid, installed, requested} \subseteq BOOLEAN
OptIn == installed => debug /\ valid
ShutdownOwner == requested = (installed /\ phase = "exited")
====
