---- MODULE TerminalAccess ----
\* One native slot. A read clones the log before releasing the core lock.
\* A resize after interrupt is legal, but input requires a running process.
CONSTANT Paths, None
VARIABLES phase, owner, pty, held, effect
vars == <<phase,owner,pty,held,effect>>
Actions == {"write","resize","clone","read","none"}
Init == /\ phase = "absent" /\ owner = None /\ pty = FALSE /\ held = None /\ effect = "none"
Spawn(p, terminal) == /\ phase = "absent" /\ phase' = "running" /\ owner' = p
                      /\ pty' = terminal /\ effect' = "none" /\ UNCHANGED held
Process(next) == /\ <<phase,next>> \in {<<"running","interrupting">>,<<"interrupting","escalated">>,
                                          <<"running","escalated">>,
                                          <<"running","draining">>,<<"interrupting","draining">>,
                                          <<"escalated","draining">>,<<"draining","absent">>}
                 /\ phase' = next /\ owner' = IF next = "absent" THEN None ELSE owner
                 /\ pty' = IF next = "absent" THEN FALSE ELSE pty
                 /\ effect' = "none" /\ UNCHANGED held
Access(p, op) ==
    LET allowed == pty /\ p = owner /\
        CASE op = "write" -> phase = "running"
          [] op = "resize" -> phase \in {"running","interrupting","escalated"}
          [] OTHER -> phase # "absent" /\ held = None
    IN /\ effect' = IF allowed THEN op ELSE "none"
       /\ held' = IF allowed /\ op = "clone" THEN p ELSE held
       /\ UNCHANGED <<phase,owner,pty>>
Read == /\ held # None /\ held' = None /\ effect' = "read"
        /\ UNCHANGED <<phase,owner,pty>>
Next == \/ \E p \in Paths, terminal \in BOOLEAN : Spawn(p,terminal)
        \/ \E next \in {"interrupting","escalated","draining","absent"} : Process(next)
        \/ \E p \in Paths, op \in {"write","resize","clone"} : Access(p,op)
        \/ Read
Spec == Init /\ [][Next]_vars
TypeOK == /\ phase \in {"absent","running","interrupting","escalated","draining"}
          /\ {owner,held} \subseteq Paths \cup {None} /\ pty \in BOOLEAN /\ effect \in Actions
WriteOnlyRunning == effect = "write" => pty /\ phase = "running"
ResizeOnlyOwned == effect = "resize" => pty /\ phase \in {"running","interrupting","escalated"}
NoForeignControl == [][\A p \in Paths, op \in {"write","resize","clone"} :
                       Access(p,op) /\ p # owner => effect' = "none"]_vars
SnapshotRead == [][effect' = "read" => held \in Paths]_vars
====
