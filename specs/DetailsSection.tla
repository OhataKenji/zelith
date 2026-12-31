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

\* Serde omits the two detail lists from IPC, leaving the BEP message intact.
ActionSummaryJson(summary) ==
    LET cache == summary.action_cache_statistics
    IN [k \in DOMAIN summary \ {"action_data"} |->
        IF k = "action_cache_statistics" THEN [f \in DOMAIN cache \ {"miss_details"} |-> cache[f]]
        ELSE summary[k]]

ActionSummaryRows(summary) ==
    IF MetricsBody # "groups" THEN <<>>
    ELSE [summary EXCEPT !.runner_count = [i \in DOMAIN summary.runner_count |->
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

\* Detail lists vary independently of the displayed totals and ordered runners.
ActionSummaryMatchesBep ==
    \A executed, a, b \in 0..2, hits, misses \in 0..1, data, details \in {<<>>, <<2>>} :
        LET first == [name |-> "runner", count |-> a, exec_kind |-> "remote"]
            second == [name |-> "runner", count |-> b, exec_kind |-> "local"]
            json(rows) == ActionSummaryJson([
                actions_executed |-> executed, runner_count |-> rows, action_data |-> data,
                action_cache_statistics |-> [hits |-> hits, misses |-> misses, miss_details |-> details]])
            expected(rows) == [actions_executed |-> executed, runner_count |-> rows,
                               action_cache_statistics |-> [hits |-> hits, misses |-> misses]]
            matches(rows, shown) ==
                /\ json(rows) = expected(rows)
                /\ ActionSummaryRows(json(rows)) = IF MetricsBody = "groups" THEN expected(shown) ELSE <<>>
        IN /\ matches(<<>>, <<>>)
           /\ matches(<<first, second>>, <<<<"runner", a, "remote">>, <<"runner", b, "local">>>>)
=============================================================================
