---- MODULE HistoryFilter ----
\* Explicit state machine for History's filter controls (`src/lib/invocation.ts`
\* and `src/AppView.svelte`). History defaults to build/test/run ("core"), can
\* toggle between "core" and "all" commands independently of status/day, reveals
\* all rows when the command palette selects a hidden invocation, opens a day
\* from Analytics, and resets on creation of a new workspace instance.

\* Days abstracts complete chart-day selections (date, workspace, BEP result,
\* and target pattern). Clearing the day clears the whole chart constraint.
CONSTANTS Days, None

VARIABLES status, commands, day

vars == <<status, commands, day>>

Statuses == {"all", "failed", "running"}
CommandScopes == {"core", "all", "exact"}

TypeOK ==
  /\ status \in Statuses
  /\ commands \in CommandScopes
  /\ day \in Days \cup {None}

Init ==
  /\ status = "all"
  /\ commands = "core"
  /\ day = None

SetStatus(s) ==
  /\ s \in Statuses
  /\ status' = s
  /\ UNCHANGED <<commands, day>>

SetCommands(c) ==
  /\ c \in {"core", "all"}
  /\ commands' = c
  /\ UNCHANGED <<status, day>>

OpenFromAnalytics(d, c) ==
  /\ d \in Days
  /\ c \in CommandScopes
  /\ status' = "all"
  /\ commands' = c
  /\ day' = d

ClearDay ==
  /\ day' = None
  /\ UNCHANGED <<status, commands>>

RevealAll ==
  /\ status' = "all"
  /\ commands' = "all"
  /\ day' = None

ResetWorkspace ==
  /\ status' = "all"
  /\ commands' = "core"
  /\ day' = None

Next ==
  \/ \E s \in Statuses : SetStatus(s)
  \/ \E c \in CommandScopes : SetCommands(c)
  \/ \E d \in Days, c \in CommandScopes : OpenFromAnalytics(d, c)
  \/ ClearDay
  \/ RevealAll
  \/ ResetWorkspace

Spec == Init /\ [][Next]_vars

\* RevealAll clears every filter so any hidden invocation is visible.
RevealShowsEverything ==
  [][RevealAll => (status' = "all" /\ commands' = "all" /\ day' = None)]_vars

\* Clearing the day preserves status and command scope.
ClearDayPreservesOthers ==
  [][ClearDay => (status' = status /\ commands' = commands)]_vars

\* Changing status preserves command scope and day.
StatusPreservesOthers ==
  [][(\E s \in Statuses : SetStatus(s)) => (commands' = commands /\ day' = day)]_vars

\* Changing command scope preserves status and day.
CommandsPreservesOthers ==
  [][(\E c \in CommandScopes : SetCommands(c)) => (status' = status /\ day' = day)]_vars

====
