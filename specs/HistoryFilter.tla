---- MODULE HistoryFilter ----
\* Each workspace retains two independent filters. Menu navigation stutters.
\* Analytics.tla checks that a day click uses the displayed chart. Here
\* commands represents the command and its arguments, and result is
\* the recorded outcome. History allows either a result or a live status.
CONSTANTS Days, None, Unknown
VARIABLES status, history, analytics
vars == <<status, history, analytics>>

Statuses == {"all", "failed", "running"}
CommandScopes == {"core", "all", "exact"}
Results == {"all", "failed"}
Roots == {"app", "tools", Unknown, None}
\* workspaceId is null for the current repository and "*" for all workspaces.
Workspaces == {"feature/app", "main/tools", None, "*"}

Filters == [root: Roots, workspace: Workspaces,
            commands: CommandScopes, result: Results, day: Days \cup {None}]
Default == [root |-> None, workspace |-> None, commands |-> "core", result |-> "all", day |-> None]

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

ChangeScope(f, updated) ==
  \/ \E r \in Roots : updated = [f EXCEPT !.root = r]
  \/ \E w \in Workspaces : updated = [f EXCEPT !.workspace = w]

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

RevealCommands ==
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
  \/ /\ ChangeScope(history, history')
     /\ UNCHANGED <<status, analytics>>
  \/ /\ ChangeScope(analytics, analytics')
     /\ UNCHANGED <<status, history>>
  \/ \E c \in CommandScopes, r \in Results, d \in Days \cup {None} :
       SetAnalytics([analytics EXCEPT !.commands = c, !.result = r, !.day = d])
  \/ \E d \in Days : OpenFromAnalytics(d)
  \/ ClearDay
  \/ RevealCommands
  \/ ResetWorkspace

Spec == Init /\ [][Next]_vars

IndependentEdits ==
  [][~ResetWorkspace => (UNCHANGED analytics \/ UNCHANGED <<status, history>>)]_vars

DayCopiesConditions ==
  [][\A d \in Days : OpenFromAnalytics(d) =>
       /\ status' = "all" /\ history'.day = d
       /\ history'.root = analytics.root
       /\ history'.workspace = analytics.workspace
       /\ history'.commands = analytics.commands
       /\ history'.result = analytics.result
       /\ UNCHANGED analytics]_vars

RevealInRepository ==
  [][RevealCommands => (status' = "all" /\ history'.commands = "all"
                        /\ history'.root = None /\ history'.workspace = None
                        /\ history'.day = None /\ history'.result = "all")]_vars

ResetToRepository ==
  [][ResetWorkspace => history'.workspace = None /\ analytics'.workspace = None]_vars

ClearDayPreservesOthers ==
  [][ClearDay => UNCHANGED <<status, history.commands, history.result, history.root, history.workspace>>]_vars

StatusOrResultPreservesOthers ==
  [][((\E s \in Statuses : SetStatus(s)) \/ (\E r \in Results : SetResult(r))) =>
       UNCHANGED <<history.commands, history.day, history.root, history.workspace>>]_vars

CommandsPreservesOthers ==
  [][(\E c \in CommandScopes : SetCommands(c)) =>
       UNCHANGED <<status, history.day, history.result, history.root, history.workspace>>]_vars

IndependentScopeEdits ==
  [][(ChangeScope(history, history') =>
        UNCHANGED history.root \/ UNCHANGED history.workspace) /\
     (ChangeScope(analytics, analytics') =>
        UNCHANGED analytics.root \/ UNCHANGED analytics.workspace)]_vars
====
