---- MODULE RedactHistory ----
\* One offline BEP file, with two events. A bit denotes a field that
\* needs masking. Unrelated fields and compression are abstracted away.
EXTENDS Naturals
VARIABLES file, apply, phase, temp
vars == <<file, apply, phase, temp>>
Files == [1..2 -> BOOLEAN]
Masked == [i \in 1..2 |-> FALSE]

Init == /\ file \in Files
        /\ apply \in BOOLEAN
        /\ phase = "read"
        /\ temp = <<>>

Read == /\ phase = "read"
        /\ temp' = <<FALSE>>
        /\ phase' = "partial"
        /\ UNCHANGED <<file, apply>>

Finish == /\ phase = "partial"
          /\ temp' = <<temp[1], FALSE>>
          /\ phase' = IF apply /\ file # temp' THEN "ready" ELSE "done"
          /\ UNCHANGED <<file, apply>>

\* Temporary output is published only after EOF and a successful sync.
Replace == /\ phase = "ready"
           /\ file' = temp
           /\ phase' = "done"
           /\ UNCHANGED <<apply, temp>>

Fail == /\ phase \in {"read", "partial", "ready"}
        /\ phase' = "failed"
        /\ UNCHANGED <<file, apply, temp>>

Retry == /\ phase \in {"done", "failed"}
         /\ apply' \in BOOLEAN
         /\ phase' = "read"
         /\ temp' = <<>>
         /\ UNCHANGED file

Next == Read \/ Finish \/ Replace \/ Fail \/ Retry
Spec == Init /\ [][Next]_vars

CompleteFiles == file \in Files
ApplyMasksBoth == (apply /\ phase = "done") => file = Masked
OnlyPublishComplete == [][file' # file => (apply /\ phase = "ready" /\ file' = Masked)]_vars
NoChangeOnFailure == [][phase' = "failed" => UNCHANGED file]_vars
SkipClean == file = Masked => phase # "ready"
====
