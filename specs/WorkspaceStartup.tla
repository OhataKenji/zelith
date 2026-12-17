------------------------- MODULE WorkspaceStartup -------------------------
\* One selected workspace, optionally with a superseded read on the same
\* path. The first scan releases its slot on success, partial data or failure.
\* TargetSnapshot checks publication. Launch checks subsequent user starts.
VARIABLES scan, prior, visible, info
vars == <<scan, prior, visible, info>>

Init == /\ scan = "waiting" /\ prior \in BOOLEAN
        /\ visible = TRUE /\ info = FALSE

Eligible == visible /\ ~prior /\ scan \in {"settled", "unavailable"}

Receiver == /\ scan = "waiting" /\ scan' \in {"running", "unavailable"}
            /\ UNCHANGED <<prior, visible, info>>
Finish == /\ scan = "running" /\ scan' = "settled"
          /\ UNCHANGED <<prior, visible, info>>
Drain == /\ prior /\ prior' = FALSE /\ UNCHANGED <<scan, visible, info>>
Navigate == /\ visible' = ~visible /\ UNCHANGED <<scan, prior, info>>
LoadInfo == /\ Eligible /\ ~info /\ info' = TRUE
            /\ UNCHANGED <<scan, prior, visible>>

Next == Receiver \/ Finish \/ Drain \/ Navigate \/ LoadInfo
Spec == Init /\ [][Next]_vars /\ WF_vars(LoadInfo)

Ordered == [][(~info /\ info') => visible /\ ~prior /\ scan \notin {"waiting", "running"}]_vars
VisibleAfterDrain == Eligible ~> (info \/ ~visible)
=============================================================================
