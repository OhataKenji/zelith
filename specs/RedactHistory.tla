---- MODULE RedactHistory ----
\* Two BEP frames. Each needs masking or can be copied verbatim.
\* The original can differ from its re-encoding in order or length.
EXTENDS Naturals
VARIABLES file, apply, phase, temp
vars == <<file, apply, phase, temp>>
Reencoded == <<1, 2>>
Frame == [dirty : BOOLEAN, bytes : {Reencoded, <<2, 1>>, <<1, 2, 3>>}]
Files == [1..2 -> Frame]
Clean == \A i \in 1..2 : ~file[i].dirty
Accept(f) == ~f.dirty \/ f.bytes = Reencoded
Mask(f) == IF f.dirty THEN [dirty |-> FALSE, bytes |-> Reencoded] ELSE f

Init == /\ file \in Files
        /\ apply \in BOOLEAN
        /\ phase = "read"
        /\ temp = <<>>

Read == /\ phase = "read"
        /\ Accept(file[1])
        /\ temp' = <<Mask(file[1])>>
        /\ phase' = "partial"
        /\ UNCHANGED <<file, apply>>

Finish == /\ phase = "partial"
          /\ Accept(file[2])
          /\ temp' = <<temp[1], Mask(file[2])>>
          /\ phase' = IF apply /\ file # temp' THEN "ready" ELSE "done"
          /\ UNCHANGED <<file, apply>>

\* Temporary output is published only after EOF and a successful sync.
Replace == /\ phase = "ready"
           /\ file' = temp
           /\ phase' = "done"
           /\ UNCHANGED <<apply, temp>>

\* Includes a failed byte comparison on either frame.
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
ApplyMasksBoth == (apply /\ phase = "done") => Clean
OnlyPublishComplete == [][file' # file => (apply /\ phase = "ready" /\ Clean')]_vars
NoChangeOnFailure == [][phase' = "failed" => UNCHANGED file]_vars
SkipClean == Clean => phase # "ready"
RejectLossy ==
    (phase \in {"ready", "done"}) =>
        \A i \in 1..2 : file[i].dirty => file[i].bytes = Reencoded
PreserveUnchanged ==
    [][\A i \in 1..2 : ~file[i].dirty => file'[i] = file[i]]_vars
====
