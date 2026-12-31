--------------------------- MODULE DetailsSection ---------------------------
\* InvocationView.svelte (Details section) + BuildMetricsDetails.svelte:
\* models the BEP notice, ARIA live-region announcement, and Build metrics
\* heading/body states across active tabs ("Details" vs "All"), loading, and
\* BEP section statuses.
EXTENDS Naturals

Tabs == {"Details", "All"}
\* "none" means no detail record. Read and parse errors share one presentation.
BepStatuses == {"none", "pending", "ok", "incomplete", "missing", "error"}

VARIABLES active, loading, bepStatus, hasMetrics, hasOptions
vars == <<active, loading, bepStatus, hasMetrics, hasOptions>>

HasBepData == bepStatus \in {"ok", "incomplete"}

\* All replaces the sections with a single placeholder while BEP is pending.
ShowsDetails == active = "Details" \/ (bepStatus # "pending" /\ (bepStatus # "none" \/ ~loading))
DetailsNoticeCount == IF ShowsDetails /\ bepStatus \notin {"none", "ok"} THEN 1 ELSE 0
\* Notice.svelte hides tone icons from assistive technology. Neutral
\* missing-data notices have no live role, even on the Details tab.
DetailsAnnounces == bepStatus \in {"incomplete", "error"} /\ active = "Details"

\* BuildMetricsDetails renders its heading only when BEP data exists or is loading.
ShowsMetricsHeading == ShowsDetails /\ (HasBepData \/ loading)
MetricsBody ==
    IF ~ShowsMetricsHeading THEN "none"
    ELSE IF HasBepData /\ hasMetrics THEN "groups"
    ELSE IF HasBepData THEN "empty"
    ELSE "loading"

ActionSummaryRows(summary) ==
    IF MetricsBody # "groups" THEN <<>>
    ELSE [actions_executed |-> summary.actions_executed,
          runner_count |-> [i \in DOMAIN summary.runner_count |->
              LET row == summary.runner_count[i] IN <<row.name, row.count, row.exec_kind>>]]

Init ==
    /\ active \in Tabs
    /\ loading = FALSE
    /\ bepStatus = "none"
    /\ hasMetrics = FALSE
    /\ hasOptions = FALSE

SwitchTab(t) ==
    /\ t \in Tabs
    /\ active' = t
    /\ UNCHANGED <<loading, bepStatus, hasMetrics, hasOptions>>

StartLoad ==
    /\ ~loading
    /\ loading' = TRUE
    /\ UNCHANGED <<active, bepStatus, hasMetrics, hasOptions>>

SettleLoad(s, m, o) ==
    /\ loading
    /\ s \in BepStatuses \ {"none"}
    /\ m \in BOOLEAN
    /\ o \in BOOLEAN
    /\ (s \notin {"ok", "incomplete"} => ~m /\ ~o)
    /\ loading' = FALSE
    /\ bepStatus' = s
    /\ hasMetrics' = m
    /\ hasOptions' = o
    /\ UNCHANGED active

ClearDetail ==
    /\ loading' = FALSE
    /\ bepStatus' = "none"
    /\ hasMetrics' = FALSE
    /\ hasOptions' = FALSE
    /\ UNCHANGED active

Next ==
    \/ \E t \in Tabs : SwitchTab(t)
    \/ StartLoad
    \/ \E s \in BepStatuses \ {"none"}, m \in BOOLEAN, o \in BOOLEAN : SettleLoad(s, m, o)
    \/ ClearDetail

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ active \in Tabs
    /\ loading \in BOOLEAN
    /\ bepStatus \in BepStatuses
    /\ hasMetrics \in BOOLEAN
    /\ hasOptions \in BOOLEAN
    /\ (~HasBepData => ~hasMetrics /\ ~hasOptions)

AtMostOneNotice == DetailsNoticeCount <= 1

MissingIsSilent == bepStatus = "missing" => ~DetailsAnnounces

PendingPresentation == bepStatus = "pending" =>
    /\ ~DetailsAnnounces
    /\ (IF active = "All" THEN ~ShowsDetails /\ DetailsNoticeCount = 0 /\ MetricsBody = "none"
        ELSE DetailsNoticeCount = 1 /\ ShowsMetricsHeading = loading)

NoLiveRegionOnAll == active = "All" => ~DetailsAnnounces

NoOrphanMetricsHeading == (~HasBepData /\ ~loading) => ~ShowsMetricsHeading

MetricsBodyMatchesHeading ==
    ShowsMetricsHeading <=> (MetricsBody \in {"groups", "empty", "loading"})

IncompleteKeepsPartialMetrics ==
    (bepStatus = "incomplete" /\ hasMetrics) => (DetailsNoticeCount = 1 /\ MetricsBody = "groups")

\* actions_executed varies independently of the ordered runner counts.
ActionSummaryMatchesBep ==
    \A executed, a, b \in 0..2 :
        LET first == [name |-> "runner", count |-> a, exec_kind |-> "remote"]
            second == [name |-> "runner", count |-> b, exec_kind |-> "local"]
            show(rows) == ActionSummaryRows([actions_executed |-> executed, runner_count |-> rows])
            view == show(<<first, second>>)
        IN IF MetricsBody # "groups" THEN view = <<>> /\ show(<<>>) = <<>>
           ELSE /\ show(<<>>) = [actions_executed |-> executed, runner_count |-> <<>>]
                /\ view.actions_executed = executed
                /\ view.runner_count = <<<<"runner", a, "remote">>, <<"runner", b, "local">>>>
=============================================================================
