--------------------------- MODULE HistoryFilter ---------------------------
(*
 * Explicit state model for the shared History/Analytics filter
 * (`HistoryFilter` + `AnalyticsFilter` in `src/lib/invocation.ts`).
 *
 * Verifies:
 *   1. Default History shows only core commands (`build`, `test`, `run`).
 *   2. `OpenFromAnalytics` preserves every Analytics condition (day, workspace,
 *      cmd, pattern, outcome) with zero loss and clears `runningOnly`.
 *   3. `Running` never passes a conflicting SQL `outcome` to the database.
 *   4. Clearing one field leaves all orthogonal filter fields untouched, and
 *      `ClearAll` resets to `Init`.
 *   5. `RevealAll` always exposes every invocation (command palette guarantee).
 *)

CONSTANTS Days, Commands, CoreCommands, Patterns, Workspaces
ASSUME CoreCommands \subseteq Commands

Outcomes == {"none", "ok", "failed", "interrupted", "unknown"}
CmdFilters == {"core", "all"} \union Commands

VARIABLES cmd, outcome, runningOnly, day, pattern, workspace
vars == <<cmd, outcome, runningOnly, day, pattern, workspace>>

Init ==
  /\ cmd = "core"
  /\ outcome = "none"
  /\ runningOnly = FALSE
  /\ day = "none"
  /\ pattern = "none"
  /\ workspace = "repo"

TypeOK ==
  /\ cmd \in CmdFilters
  /\ outcome \in Outcomes
  /\ runningOnly \in BOOLEAN
  /\ day \in Days \union {"none"}
  /\ pattern \in Patterns \union {"none"}
  /\ workspace \in Workspaces \union {"repo"}

RowMatchesWith(cf, outF, runF, dayF, patF, wsF, c, rowDay, pat, ws, out, live) ==
  /\ (cf = "core" => c \in CoreCommands)
  /\ (cf \in Commands => c = cf)
  /\ (dayF # "none" => rowDay = dayF)
  /\ (patF # "none" => pat = patF)
  /\ (wsF # "repo" => ws = wsF)
  /\ (runF => live)
  /\ (~runF /\ outF # "none" => out = outF)

RowMatches(c, rowDay, pat, ws, out, live) ==
  RowMatchesWith(cmd, outcome, runningOnly, day, pattern, workspace,
                 c, rowDay, pat, ws, out, live)

SetCmdScope(scope) ==
  /\ scope \in {"core", "all"}
  /\ cmd' = scope
  /\ UNCHANGED <<outcome, runningOnly, day, pattern, workspace>>

SetStatus(st) ==
  /\ st \in {"all", "failed", "running"}
  /\ IF st = "running"
     THEN runningOnly' = TRUE /\ outcome' = "none"
     ELSE runningOnly' = FALSE /\ outcome' = IF st = "failed" THEN "failed" ELSE "none"
  /\ UNCHANGED <<cmd, day, pattern, workspace>>

OpenFromAnalytics(d, c, out, pat, ws) ==
  /\ d \in Days
  /\ c \in CmdFilters
  /\ out \in Outcomes
  /\ pat \in Patterns \union {"none"}
  /\ ws \in Workspaces \union {"repo"}
  /\ day' = d
  /\ cmd' = c
  /\ outcome' = out
  /\ pattern' = pat
  /\ workspace' = ws
  /\ runningOnly' = FALSE

ClearDay ==
  /\ day # "none"
  /\ day' = "none"
  /\ UNCHANGED <<cmd, outcome, runningOnly, pattern, workspace>>

ClearWorkspace ==
  /\ workspace # "repo"
  /\ workspace' = "repo"
  /\ UNCHANGED <<cmd, outcome, runningOnly, day, pattern>>

ClearPattern ==
  /\ pattern # "none"
  /\ pattern' = "none"
  /\ UNCHANGED <<cmd, outcome, runningOnly, day, workspace>>

ClearCmd ==
  /\ cmd \in Commands
  /\ cmd' = "core"
  /\ UNCHANGED <<outcome, runningOnly, day, pattern, workspace>>

ClearOutcome ==
  /\ outcome # "none" \/ runningOnly
  /\ outcome' = "none"
  /\ runningOnly' = FALSE
  /\ UNCHANGED <<cmd, day, pattern, workspace>>

ClearAll ==
  /\ cmd' = "core"
  /\ outcome' = "none"
  /\ runningOnly' = FALSE
  /\ day' = "none"
  /\ pattern' = "none"
  /\ workspace' = "repo"

RevealAll ==
  /\ cmd' = "all"
  /\ outcome' = "none"
  /\ runningOnly' = FALSE
  /\ day' = "none"
  /\ pattern' = "none"
  /\ workspace' = "repo"

Next ==
  \/ \E sc \in {"core", "all"} : SetCmdScope(sc)
  \/ \E st \in {"all", "failed", "running"} : SetStatus(st)
  \/ \E d \in Days, c \in CmdFilters, out \in Outcomes,
        pat \in Patterns \union {"none"}, ws \in Workspaces \union {"repo"} :
       OpenFromAnalytics(d, c, out, pat, ws)
  \/ ClearDay
  \/ ClearWorkspace
  \/ ClearPattern
  \/ ClearCmd
  \/ ClearOutcome
  \/ ClearAll
  \/ RevealAll

Spec == Init /\ [][Next]_vars

\* Invariants
RunningHasNoOutcome == runningOnly => outcome = "none"

CoreExcludesNonCore ==
  cmd = "core" =>
    \A c \in Commands \ CoreCommands, d \in Days, p \in Patterns, w \in Workspaces, o \in Outcomes, l \in BOOLEAN :
      ~RowMatches(c, d, p, w, o, l)

ExactCmdMatchesOnlyThatCmd ==
  cmd \in Commands =>
    \A c \in Commands, d \in Days, p \in Patterns, w \in Workspaces, o \in Outcomes, l \in BOOLEAN :
      RowMatches(c, d, p, w, o, l) => c = cmd

\* Action properties
OpenFromAnalyticsPreservesAll ==
  [][\A d \in Days, c \in CmdFilters, out \in Outcomes,
        pat \in Patterns \union {"none"}, ws \in Workspaces \union {"repo"} :
      OpenFromAnalytics(d, c, out, pat, ws) =>
        (day' = d /\ cmd' = c /\ outcome' = out /\ pattern' = pat /\ workspace' = ws /\ ~runningOnly')]_vars

ClearOrthogonal ==
  [][ /\ (ClearDay => UNCHANGED <<cmd, outcome, runningOnly, pattern, workspace>>)
      /\ (ClearWorkspace => UNCHANGED <<cmd, outcome, runningOnly, day, pattern>>)
      /\ (ClearPattern => UNCHANGED <<cmd, outcome, runningOnly, day, workspace>>)
      /\ (ClearCmd => UNCHANGED <<outcome, runningOnly, day, pattern, workspace>>)
      /\ (ClearOutcome => UNCHANGED <<cmd, day, pattern, workspace>>) ]_vars

ClearAllResetsToInit ==
  [][ClearAll =>
      (cmd' = "core" /\ outcome' = "none" /\ ~runningOnly' /\ day' = "none" /\ pattern' = "none" /\ workspace' = "repo")]_vars

RevealAllShowsEverything ==
  [][RevealAll =>
      \A c \in Commands, d \in Days, p \in Patterns, w \in Workspaces, o \in Outcomes, l \in BOOLEAN :
        RowMatchesWith(cmd', outcome', runningOnly', day', pattern', workspace', c, d, p, w, o, l)]_vars

=============================================================================
