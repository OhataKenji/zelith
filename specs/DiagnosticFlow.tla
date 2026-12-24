---------------------------- MODULE DiagnosticFlow ----------------------------
\* One History visit owns the last successful right ID. CompareNavigation
\* checks the visit sequence. Interaction handles replies after unmount.
CONSTANTS Ws, Inv

None == "none"
Pages == {"targets", "history", "analytics", "workspace"}
Tabs == {"all", "targets", "details", "logs", "timing", "compare"}
ReaderPhases == {"empty", "loading", "ready", "failed"}
ComparePhases == {"idle", "loading", "ready", "failed"}

VARIABLES
  ws,
  page,
  selected,
  tab,
  detail,
  compare,
  compareTarget,
  baseline,
  running

vars == <<ws, page, selected, tab, detail, compare, compareTarget, baseline, running>>

TypeOK ==
  /\ ws \in Ws
  /\ page \in Pages
  /\ selected \in Inv \cup {None}
  /\ tab \in Tabs
  /\ detail \in ReaderPhases
  /\ compare \in ComparePhases
  /\ compareTarget \in Inv \cup {None}
  /\ baseline \in Inv \cup {None}
  /\ running \subseteq Inv

Init ==
  /\ ws \in Ws
  /\ page = "history"
  /\ selected = None
  /\ tab = "all"
  /\ detail = "empty"
  /\ compare = "idle"
  /\ compareTarget = None
  /\ baseline = None
  /\ running = {}

ResetCompare ==
  /\ compare' = "idle"
  /\ compareTarget' = None

SwitchWorkspace(w) ==
  /\ w \in Ws
  /\ w # ws
  /\ ws' = w
  /\ selected' = None
  /\ tab' = "all"
  /\ detail' = "empty"
  /\ ResetCompare
  /\ baseline' = None
  /\ UNCHANGED <<page, running>>

OpenPage(p) ==
  /\ p \in Pages
  /\ p # page
  /\ page' = p
  /\ IF p # "history"
     THEN ResetCompare
     ELSE UNCHANGED <<compare, compareTarget>>
  /\ UNCHANGED <<ws, selected, tab, detail, baseline, running>>

SelectInvocation(i) ==
  /\ i \in Inv
  /\ page \in {"history", "analytics"}
  /\ page' = "history"
  /\ selected' = i
  /\ IF selected # i
     THEN /\ detail' = "empty"
          /\ tab' = "all"
          /\ ResetCompare
     ELSE /\ UNCHANGED <<detail, tab>>
          /\ IF page # "history" THEN ResetCompare ELSE UNCHANGED <<compare, compareTarget>>
  /\ baseline' = IF selected = i THEN baseline ELSE None
  /\ UNCHANGED <<ws, running>>

SelectTab(t) ==
  /\ page = "history"
  /\ selected # None
  /\ t \in Tabs
  /\ t # tab
  /\ tab' = t
  /\ IF t # "compare"
     THEN ResetCompare
     ELSE UNCHANGED <<compare, compareTarget>>
  /\ UNCHANGED <<ws, page, selected, detail, baseline, running>>

StartDetail ==
  /\ page = "history"
  /\ selected # None
  /\ selected \notin running
  /\ detail \in {"empty", "failed"}
  /\ detail' = "loading"
  /\ UNCHANGED <<ws, page, selected, tab, compare, compareTarget, baseline, running>>

FinishDetail(ok) ==
  /\ detail = "loading"
  /\ detail' = IF ok THEN "ready" ELSE "failed"
  /\ UNCHANGED <<ws, page, selected, tab, compare, compareTarget, baseline, running>>

StartCompare(other) ==
  /\ page = "history"
  /\ tab = "compare"
  /\ selected # None
  /\ selected \notin running
  /\ detail = "ready"
  /\ compare # "loading"
  /\ other \in Inv
  /\ IF other \in running
     THEN /\ compare' = "failed"
          /\ compareTarget' = None
     ELSE /\ compare' = "loading"
          /\ compareTarget' = other
  /\ UNCHANGED <<ws, page, selected, tab, detail, baseline, running>>

FinishCompare(ok) ==
  /\ compare = "loading"
  /\ compare' = IF ok THEN "ready" ELSE "failed"
  /\ baseline' = IF ok THEN compareTarget ELSE baseline
  /\ compareTarget' = IF ok THEN compareTarget ELSE None
  /\ UNCHANGED <<ws, page, selected, tab, detail, running>>

StartRun(i) ==
  /\ i \in Inv
  /\ i \notin running
  /\ running' = running \cup {i}
  /\ IF selected = i
     THEN /\ detail' = "empty"
          /\ ResetCompare
     ELSE UNCHANGED <<detail, compare, compareTarget>>
  /\ UNCHANGED <<ws, page, selected, tab, baseline>>

FinishRun(i) ==
  /\ i \in running
  /\ running' = running \ {i}
  /\ UNCHANGED <<ws, page, selected, tab, detail, compare, compareTarget, baseline>>

Next ==
  \/ \E w \in Ws : SwitchWorkspace(w)
  \/ \E p \in Pages : OpenPage(p)
  \/ \E i \in Inv : SelectInvocation(i)
  \/ \E t \in Tabs : SelectTab(t)
  \/ StartDetail
  \/ FinishDetail(TRUE)
  \/ FinishDetail(FALSE)
  \* Restore before accepting a new choice. With no saved ID the first
  \* successful read may come from automatic or manual selection.
  \/ IF compare = "idle" /\ baseline # None THEN StartCompare(baseline)
     ELSE \E i \in Inv : StartCompare(i)
  \/ FinishCompare(TRUE)
  \/ FinishCompare(FALSE)
  \/ \E i \in Inv : StartRun(i)
  \/ \E i \in Inv : FinishRun(i)

Spec == Init /\ [][Next]_vars

\* Safety invariants
SavedReadsOnlyWhenSettled ==
  detail # "empty" =>
    (selected # None /\ selected \notin running)

CompareRequiresReadyLeft ==
  compare \in {"loading", "ready"} =>
    (page = "history" /\ tab = "compare" /\ selected # None /\ selected \notin running /\ detail = "ready")

\* Running right ids hide the displayed right-hand values without evicting
\* the chosen baseline or cancelling an already admitted request.
CompareTargetKnown == compare \in {"loading","ready"} => compareTarget \in Inv
RightAdmission == [][compare # "loading" /\ compare' = "loading" =>
                      compareTarget' \notin running]_vars
RightVisibilityOnly == [][running # running' /\ selected \notin (running' \ running) =>
                           UNCHANGED <<compare,compareTarget,baseline>>]_vars
ComparisonMountedOnlyOnCompareTab ==
  (page # "history" \/ tab # "compare") =>
    (compare = "idle" /\ compareTarget = None)

ReadyBaseline == compare = "ready" => baseline = compareTarget

\* A row can contain both an incomparable value and a visible change.
\* Visible changes can be in another option or later in the same mirror list.
\* Unit tests cover how the option text is split and matched.
OptionKeys == {"env", "jobs", "firstMirror", "secondMirror"}
OptionRow(parts, moved) ==
  LET ready == compare = "ready" /\ compareTarget \notin running
      changes == {k \in OptionKeys : parts[k] = "changed"}
      hidden == \E k \in OptionKeys : parts[k] = "unknown"
  IN [status |-> CASE ~ready -> "unknown"
                   [] ready /\ (moved \/ changes # {}) -> "changed"
                   [] OTHER -> IF hidden THEN "unknown" ELSE "same",
      highlight |-> IF ready THEN changes ELSE {},
      orderOnly |-> ready /\ moved /\ changes = {},
      explain |-> ready /\ hidden]

OptionHighlights ==
  \A parts \in [OptionKeys -> {"same", "changed", "unknown"}] :
    \* Only rows with redactions match by name instead of diffing all text.
    \A moved \in (IF \E k \in OptionKeys : parts[k] = "unknown" THEN BOOLEAN ELSE {FALSE}) :
    LET row == OptionRow(parts, moved)
    IN /\ (row.status = "changed" <=> row.highlight # {} \/ row.orderOnly)
       /\ \A k \in OptionKeys :
            /\ (k \in row.highlight => parts[k] = "changed")
            /\ (parts[k] = "unknown" => row.status # "same")
       /\ IF compare = "ready" /\ compareTarget \notin running
          THEN /\ \A k \in OptionKeys : parts[k] = "changed" => k \in row.highlight
               /\ (row.orderOnly <=> moved /\ \A k \in OptionKeys : parts[k] # "changed")
               /\ (row.explain <=> \E k \in OptionKeys : parts[k] = "unknown")
          ELSE row.highlight = {} /\ ~row.orderOnly /\ ~row.explain

RestoreSavedBaseline ==
  [][compare = "idle" /\ baseline # None /\ compare' = "loading" =>
       compareTarget' = baseline]_vars

OnlyActiveFinishChangesBaseline ==
  [][UNCHANGED <<ws, selected>> /\ baseline' # baseline =>
      compare = "loading" /\ compare' = "ready" /\ baseline' = compareTarget]_vars
=============================================================================
