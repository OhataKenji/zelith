------------------------------- MODULE FormDraft -------------------------------
\* One short-lived editor instance. Text values distinguish blank, invalid,
\* and two valid inputs. For target flags all nonblank values are applicable;
\* for Run, "invalid" represents targetError and gate represents canRun.
CONSTANT None
Texts == {"blank","invalid","A","B"}
VARIABLES kind, draft, applied, gate, sent
vars == <<kind,draft,applied,gate,sent>>
Init == /\ kind \in {"run","flags"} /\ applied \in Texts /\ gate \in BOOLEAN /\ sent = None
        /\ draft = (IF kind = "run" THEN applied ELSE None)
BeginFlags == kind = "flags" /\ draft = None /\ draft' = applied
              /\ UNCHANGED <<kind,applied,gate,sent>>
Edit(t) == draft # None /\ draft' = t /\ UNCHANGED <<kind,applied,gate,sent>>
Dismiss == draft # None /\ draft' = None /\ UNCHANGED <<kind,applied,gate,sent>>
Eligible == draft \in Texts \ {"blank"} /\ (kind = "flags" \/ (gate /\ draft # "invalid"))
Submit == Eligible /\ sent' = draft /\ draft' = None
          /\ applied' = (IF kind = "flags" THEN draft ELSE applied)
          /\ UNCHANGED <<kind,gate>>
ResetFlags == kind = "flags" /\ draft = None /\ applied # "blank" /\ applied' = "blank"
              /\ sent' = "blank" /\ UNCHANGED <<kind,gate,draft>>
Gate(b) == gate' = b /\ UNCHANGED <<kind,applied,draft,sent>>
Next == BeginFlags \/ Dismiss \/ Submit \/ ResetFlags
        \/ (\E t \in Texts : Edit(t)) \/ (\E b \in BOOLEAN : Gate(b))
Spec == Init /\ [][Next]_vars
SendGuard == [][kind = "run" /\ sent' # sent => Eligible /\ draft' = None]_vars
CancelPreservesApplied == [][Dismiss => UNCHANGED <<applied,sent>>]_vars
EditIsLocal == [][\A t \in Texts : Edit(t) => UNCHANGED <<applied,sent>>]_vars
=============================================================================
