---------------------------- MODULE DiagnosticFlow ----------------------------
\* Explicit end-to-end state model for Zelith's build-diagnostic navigation
\* across workspaces, pages, invocation selection, saved detail reader,
\* invocation comparison, and the session-scoped LRU cache of remembered
\* Compare baselines:
\*   Analytics -> History (selected invocation) -> Targets / Timing / Compare
\*
\* Models a finite set of workspaces `Ws`, invocations `Inv`, and LRU cache
\* capacity `MaxRemembered`, and verifies that:
\*   - saved detail reads only exist for settled invocations,
\*   - comparison only loads/displays when the left invocation is settled and
\*     ready on the Compare tab,
\*   - leaving History or the Compare tab tears down comparison state cleanly
\*     while preserving the remembered baseline cache across tab, page,
\*     invocation, and workspace switches,
\*   - a remembered baseline for <<ws, selected>> takes precedence over
\*     one native baseline lookup when returning to the Compare tab,
\*   - auto-selection and failed loads never pollute or overwrite the cache,
\*   - the LRU cache stays bounded by `MaxRemembered` with unique <<ws, left>> keys.
EXTENDS FiniteSets, Sequences, Naturals

CONSTANTS Ws, Inv, MaxRemembered

None == "none"
Pages == {"targets", "history", "analytics", "workspace"}
Tabs == {"all", "targets", "details", "logs", "timing", "compare"}
ReaderPhases == {"empty", "loading", "ready", "failed"}
ComparePhases == {"idle", "looking", "none", "loading", "ready", "failed"}

VARIABLES
  ws,
  page,
  selected,
  tab,
  detail,
  compare,
  compareTarget,
  compareRemember,
  remembered,
  running

vars == <<ws, page, selected, tab, detail, compare, compareTarget, compareRemember, remembered, running>>

\* Remove any existing entry for <<w, i>> from the LRU sequence.
RECURSIVE RemoveKey(_, _, _)
RemoveKey(seq, w, i) ==
  IF seq = <<>> THEN <<>>
  ELSE LET head == Head(seq)
           tail == RemoveKey(Tail(seq), w, i)
       IN IF head[1] = w /\ head[2] = i THEN tail ELSE <<head>> \o tail

\* Lookup the remembered baseline for <<w, i>>, or None if absent.
RECURSIVE LookupRemembered(_, _, _)
LookupRemembered(seq, w, i) ==
  IF seq = <<>> THEN None
  ELSE LET head == Head(seq)
       IN IF head[1] = w /\ head[2] = i THEN head[3]
          ELSE LookupRemembered(Tail(seq), w, i)

\* Insert or promote <<w, i, target>> to the MRU end, evicting the LRU head if over capacity.
UpsertRemembered(seq, w, i, target) ==
  LET appended == RemoveKey(seq, w, i) \o <<<<w, i, target>>>>
  IN IF Len(appended) > MaxRemembered THEN Tail(appended) ELSE appended

RememberedEntry == Ws \X Inv \X Inv

TypeOK ==
  /\ ws \in Ws
  /\ page \in Pages
  /\ selected \in Inv \cup {None}
  /\ tab \in Tabs
  /\ detail \in ReaderPhases
  /\ compare \in ComparePhases
  /\ compareTarget \in Inv \cup {None}
  /\ compareRemember \in BOOLEAN
  /\ remembered \in Seq(RememberedEntry)
  /\ Len(remembered) <= MaxRemembered
  /\ running \subseteq Inv

Init ==
  /\ ws \in Ws
  /\ page = "history"
  /\ selected = None
  /\ tab = "all"
  /\ detail = "empty"
  /\ compare = "idle"
  /\ compareTarget = None
  /\ compareRemember = FALSE
  /\ remembered = <<>>
  /\ running = {}

ResetCompare ==
  /\ compare' = "idle"
  /\ compareTarget' = None
  /\ compareRemember' = FALSE

SwitchWorkspace(w) ==
  /\ w \in Ws
  /\ w # ws
  /\ ws' = w
  /\ selected' = None
  /\ tab' = "all"
  /\ detail' = "empty"
  /\ ResetCompare
  /\ UNCHANGED <<page, remembered, running>>

OpenPage(p) ==
  /\ p \in Pages
  /\ p # page
  /\ page' = p
  /\ IF p # "history"
     THEN ResetCompare
     ELSE UNCHANGED <<compare, compareTarget, compareRemember>>
  /\ UNCHANGED <<ws, selected, tab, detail, remembered, running>>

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
          /\ IF page # "history" THEN ResetCompare ELSE UNCHANGED <<compare, compareTarget, compareRemember>>
  /\ UNCHANGED <<ws, remembered, running>>

SelectTab(t) ==
  /\ page = "history"
  /\ selected # None
  /\ t \in Tabs
  /\ t # tab
  /\ tab' = t
  /\ IF t # "compare"
     THEN ResetCompare
     ELSE UNCHANGED <<compare, compareTarget, compareRemember>>
  /\ UNCHANGED <<ws, page, selected, detail, remembered, running>>

StartDetail ==
  /\ page = "history"
  /\ selected # None
  /\ selected \notin running
  /\ detail \in {"empty", "failed"}
  /\ detail' = "loading"
  /\ UNCHANGED <<ws, page, selected, tab, compare, compareTarget, compareRemember, remembered, running>>

FinishDetail(ok) ==
  /\ detail = "loading"
  /\ detail' = IF ok THEN "ready" ELSE "failed"
  /\ UNCHANGED <<ws, page, selected, tab, compare, compareTarget, compareRemember, remembered, running>>

RestoreCompare ==
  /\ page = "history"
  /\ tab = "compare"
  /\ selected # None
  /\ selected \notin running
  /\ detail = "ready"
  /\ compare = "idle"
  /\ LET target == LookupRemembered(remembered, ws, selected)
     IN /\ target # None
        /\ IF target \in running
           THEN /\ compare' = "failed"
                /\ compareTarget' = None
                /\ compareRemember' = FALSE
           ELSE /\ compare' = "loading"
                /\ compareTarget' = target
                /\ compareRemember' = TRUE
  /\ UNCHANGED <<ws, page, selected, tab, detail, remembered, running>>

StartBaselineLookup ==
  /\ page = "history"
  /\ tab = "compare"
  /\ selected # None
  /\ selected \notin running
  /\ detail = "ready"
  /\ compare = "idle"
  /\ LookupRemembered(remembered, ws, selected) = None
  /\ compare' = "looking"
  /\ compareTarget' = None
  /\ compareRemember' = FALSE
  /\ UNCHANGED <<ws, page, selected, tab, detail, remembered, running>>

FinishBaselineLookup(other) ==
  /\ compare = "looking"
  /\ other \in Inv \cup {None}
  /\ IF other = None
     THEN /\ compare' = "none" /\ compareTarget' = None
          /\ compareRemember' = FALSE
     ELSE /\ other # selected /\ other \notin running
          /\ compare' = "loading" /\ compareTarget' = other
          /\ compareRemember' = FALSE
  /\ UNCHANGED <<ws, page, selected, tab, detail, remembered, running>>

FailBaselineLookup ==
  /\ compare = "looking"
  /\ compare' = "failed"
  /\ compareTarget' = None
  /\ compareRemember' = FALSE
  /\ UNCHANGED <<ws, page, selected, tab, detail, remembered, running>>

StartCompare(other) ==
  /\ page = "history"
  /\ tab = "compare"
  /\ selected # None
  /\ selected \notin running
  /\ detail = "ready"
  /\ compare \notin {"loading", "looking"}
  /\ other \in Inv
  /\ IF other \in running
     THEN /\ compare' = "failed"
          /\ compareTarget' = None
          /\ compareRemember' = FALSE
     ELSE /\ compare' = "loading"
          /\ compareTarget' = other
          /\ compareRemember' = TRUE
  /\ UNCHANGED <<ws, page, selected, tab, detail, remembered, running>>

FinishCompare(ok) ==
  /\ compare = "loading"
  /\ IF ok
     THEN /\ compare' = "ready"
          /\ compareRemember' = FALSE
          /\ UNCHANGED compareTarget
          /\ remembered' = IF compareRemember
                           THEN UpsertRemembered(remembered, ws, selected, compareTarget)
                           ELSE remembered
     ELSE /\ compare' = "failed"
          /\ compareTarget' = None
          /\ compareRemember' = FALSE
          /\ UNCHANGED remembered
  /\ UNCHANGED <<ws, page, selected, tab, detail, running>>

StartRun(i) ==
  /\ i \in Inv
  /\ i \notin running
  /\ running' = running \cup {i}
  /\ IF selected = i
     THEN /\ detail' = "empty"
          /\ ResetCompare
     ELSE UNCHANGED <<detail, compare, compareTarget, compareRemember>>
  /\ UNCHANGED <<ws, page, selected, tab, remembered>>

FinishRun(i) ==
  /\ i \in running
  /\ running' = running \ {i}
  /\ UNCHANGED <<ws, page, selected, tab, detail, compare, compareTarget, compareRemember, remembered>>

Next ==
  \/ \E w \in Ws : SwitchWorkspace(w)
  \/ \E p \in Pages : OpenPage(p)
  \/ \E i \in Inv : SelectInvocation(i)
  \/ \E t \in Tabs : SelectTab(t)
  \/ StartDetail
  \/ FinishDetail(TRUE)
  \/ FinishDetail(FALSE)
  \/ RestoreCompare
  \/ StartBaselineLookup
  \/ \E i \in Inv \cup {None} : FinishBaselineLookup(i)
  \/ FailBaselineLookup
  \/ \E i \in Inv : StartCompare(i)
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
  compare \in {"looking", "loading", "ready"} =>
    (page = "history" /\ tab = "compare" /\ selected # None /\ selected \notin running /\ detail = "ready")

\* Running right ids hide the displayed right-hand values without evicting
\* the chosen baseline or cancelling an already admitted request.
CompareTargetKnown == compare \in {"loading","ready"} => compareTarget \in Inv
RightAdmission == [][compare # "loading" /\ compare' = "loading" =>
                      compareTarget' \notin running]_vars
RightVisibilityOnly == [][running # running' /\ selected \notin (running' \ running) =>
                           UNCHANGED <<compare,compareTarget,remembered>>]_vars
\* On overflow the oldest *other* key goes, including after an earlier
\* promotion. Newest/previous entries cannot silently be evicted instead.
EvictOldest ==
  [][Len(remembered) = MaxRemembered /\ compare = "loading" /\ compare' = "ready" /\ compareRemember /\
     LookupRemembered(remembered,ws,selected) = None =>
     /\ LookupRemembered(remembered',Head(remembered)[1],Head(remembered)[2]) = None
     /\ remembered'[Len(remembered')] = <<ws,selected,compareTarget>>]_vars

ComparisonMountedOnlyOnCompareTab ==
  (page # "history" \/ tab # "compare") =>
    (compare = "idle" /\ compareTarget = None /\ ~compareRemember)

CompareRememberOnlyWhileLoading ==
  compareRemember => compare = "loading"

RememberedBounded ==
  Len(remembered) <= MaxRemembered

RememberedUniqueKeys ==
  \A j, k \in 1..Len(remembered) :
    (j # k) => (remembered[j][1] # remembered[k][1] \/ remembered[j][2] # remembered[k][2])

\* Action properties
AutoCompareNeverOverridesRemembered ==
  [][compare = "idle" /\ compare' = "looking" /\ ~compareRemember' =>
      LookupRemembered(remembered, ws, selected) = None]_vars

FailurePreservesRemembered ==
  [][compare = "loading" /\ compare' = "failed" => remembered' = remembered]_vars

OnlyActiveFinishUpdatesRemembered ==
  [][remembered' # remembered =>
      compare = "loading" /\ compare' = "ready" /\ compareRemember /\
      page = "history" /\ tab = "compare" /\ selected # None]_vars
=============================================================================
