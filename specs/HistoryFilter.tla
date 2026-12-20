---- MODULE HistoryFilter ----
\* Each workspace retains two independent filters. Menu navigation stutters.
\* Analytics.tla checks that a day click uses the displayed chart. Here
\* commands represents the command/workspace/pattern tuple, and result is
\* the recorded outcome. History allows either a result or a live status.
CONSTANTS Days, None
VARIABLES status, history, analytics
vars == <<status, history, analytics>>

Statuses == {"all", "failed", "running"}
CommandScopes == {"core", "all", "exact"}
Results == {"all", "failed"}
Filters == [commands: CommandScopes, result: Results, day: Days \cup {None}]
Default == [commands |-> "core", result |-> "all", day |-> None]

TypeOK ==
  /\ status \in Statuses
  /\ history \in Filters
  /\ analytics \in Filters

ExclusiveStatusAndResult == status = "all" \/ history.result = "all"

Init ==
  /\ status = "all"
  /\ history = Default
  /\ analytics = Default

SetStatus(s) ==
  /\ status' = s
  /\ history' = IF s = "all" THEN history ELSE [history EXCEPT !.result = "all"]
  /\ UNCHANGED analytics

SetCommands(c) ==
  /\ history' = [history EXCEPT !.commands = c]
  /\ UNCHANGED <<status, analytics>>

SetResult(r) ==
  /\ history' = [history EXCEPT !.result = r]
  /\ status' = IF r = "all" THEN status ELSE "all"
  /\ UNCHANGED analytics

SetAnalytics(f) ==
  /\ analytics' = f
  /\ UNCHANGED <<status, history>>

OpenFromAnalytics(d) ==
  /\ status' = "all"
  /\ history' = [analytics EXCEPT !.day = d]
  /\ UNCHANGED analytics

ClearDay ==
  /\ history' = [history EXCEPT !.day = None]
  /\ UNCHANGED <<status, analytics>>

RevealAll ==
  /\ status' = "all"
  /\ history' = [Default EXCEPT !.commands = "all"]
  /\ UNCHANGED analytics

ResetWorkspace ==
  /\ status' = "all"
  /\ history' = Default
  /\ analytics' = Default

Next ==
  \/ \E s \in Statuses : SetStatus(s)
  \/ \E c \in CommandScopes : SetCommands(c)
  \/ \E r \in Results : SetResult(r)
  \/ \E f \in Filters : SetAnalytics(f)
  \/ \E d \in Days : OpenFromAnalytics(d)
  \/ ClearDay
  \/ RevealAll
  \/ ResetWorkspace

Spec == Init /\ [][Next]_vars

IndependentEdits ==
  [][~ResetWorkspace => (UNCHANGED analytics \/ UNCHANGED <<status, history>>)]_vars

DayCopiesConditions ==
  [][\A d \in Days : OpenFromAnalytics(d) =>
       /\ status' = "all" /\ history'.day = d
       /\ history'.commands = analytics.commands
       /\ history'.result = analytics.result
       /\ UNCHANGED analytics]_vars

RevealShowsEverything ==
  [][RevealAll => (status' = "all" /\ history'.commands = "all"
                   /\ history'.day = None /\ history'.result = "all")]_vars

ClearDayPreservesOthers ==
  [][ClearDay => UNCHANGED <<status, history.commands, history.result>>]_vars

StatusOrResultPreservesOthers ==
  [][((\E s \in Statuses : SetStatus(s)) \/ (\E r \in Results : SetResult(r))) =>
       UNCHANGED <<history.commands, history.day>>]_vars

CommandsPreservesOthers ==
  [][(\E c \in CommandScopes : SetCommands(c)) =>
       UNCHANGED <<status, history.day, history.result>>]_vars

====
