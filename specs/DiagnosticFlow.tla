---------------------------- MODULE DiagnosticFlow ----------------------------
EXTENDS Integers, FiniteSets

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
          /\ tab' = IF page = "history" THEN tab ELSE "all"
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

\* Both reads use the left invocation's owner, which may differ from ws.
\* ComparisonScope checks repository visibility. ViewRequest retires replies.
ExecutionLogInputs(open, owner) ==
  IF "executionLog" \in open /\ compare = "ready" /\ compareTarget \notin running
  THEN LET scope == owner[selected]
       IN [left |-> <<scope, selected>>, right |-> <<scope, compareTarget>>]
  ELSE None

ExecutionLogPair ==
  \A owner \in [Inv -> Ws], open \in SUBSET {"commandOptions", "startupOptions", "executionLog"} :
    IF /\ "executionLog" \in open /\ page = "history" /\ tab = "compare"
       /\ detail = "ready" /\ compare = "ready"
       /\ {selected, baseline} \subseteq (Inv \ running)
    THEN ExecutionLogInputs(open, owner) =
           [left |-> <<owner[selected], selected>>, right |-> <<owner[selected], baseline>>]
    ELSE ExecutionLogInputs(open, owner) = None

\* Each value represents one record's full content after resolving its
\* references. Rank in the shared set models a common ID for both logs.
ExecutionLogReferences ==
  LET ids == 1..2
  IN \A left, right \in [ids -> 1..3] :
    LET contents == {left[i] : i \in ids} \cup {right[i] : i \in ids}
        ref(value) == 1 + Cardinality({v \in contents : v < value})
    IN \A i, j \in ids : (ref(left[i]) = ref(right[j])) <=> (left[i] = right[j])

\* Three spawns in recording order. Numbers rank paths and JSON lexically.
\* Changing arguments may permute JSON ranks, but the second spawn still
\* produces the smallest path, even with its additional output.
ExecutionLogSpawnOrder ==
  LET outputs == <<{2}, {1, 4}, {3}>>
      ids == DOMAIN outputs
      first(i) == CHOOSE p \in outputs[i] : \A q \in outputs[i] : p <= q
  IN \A json \in [ids -> 1..3] :
    LET before(i, j) == first(i) < first(j) \/ (first(i) = first(j) /\ json[i] < json[j])
        rank(i) == 1 + Cardinality({j \in ids : before(j, i)})
    IN <<rank(1), rank(2), rank(3)>> = <<2, 1, 3>>

\* Positions in the merged JSON lines distinguish repeated records. Nine
\* positions allow seven unchanged lines between edits, enough for a gap.
ExecutionLogContext ==
  LET lines == 1..9
  IN \A edits \in SUBSET lines :
    LET same == lines \ edits
        runs == {r \in same \X same :
                   /\ r[1] <= r[2] /\ r[1]..r[2] \subseteq same
                   /\ r[1]-1 \notin same /\ r[2]+1 \notin same}
        edges(first, last) ==
          {i \in first..last : (first-1 \in edits /\ i < first+3)
                            \/ (last+1 \in edits /\ i > last-3)}
        shown == edits \cup UNION {edges(r[1], r[2]) : r \in runs}
    IN /\ shown = lines \cap UNION {(i-3)..(i+3) : i \in edits}
       /\ \A leftOnly \in SUBSET edits :
            LET left == shown \ (edits \ leftOnly)
                right == shown \ leftOnly
            IN IF edits = {} THEN left = {} /\ right = {} ELSE left # right

RestoreSavedBaseline ==
  [][compare = "idle" /\ baseline # None /\ compare' = "loading" =>
       compareTarget' = baseline]_vars

OnlyActiveFinishChangesBaseline ==
  [][UNCHANGED <<ws, selected>> /\ baseline' # baseline =>
      compare = "loading" /\ compare' = "ready" /\ baseline' = compareTarget]_vars
=============================================================================
