--------------------------- MODULE DetailsSection ---------------------------
\* InvocationView.svelte (Details section) + BuildMetricsDetails.svelte:
\* models the BEP notice, ARIA live-region announcement, and Build metrics
\* heading/body states across active tabs ("Details" vs "All"), loading, and
\* BEP section statuses.
EXTENDS Naturals

Tabs == {"Details", "All"}
BepStatuses == {"none", "ok", "incomplete", "missing", "error"}

VARIABLES active, loading, bepStatus, hasMetrics, hasOptions
vars == <<active, loading, bepStatus, hasMetrics, hasOptions>>

HasBepData == bepStatus \in {"ok", "incomplete"}

\* Exactly one BEP notice is hoisted to Details when a detail record exists
\* with a non-"ok" BEP status. Options renders plain empty text when ok without
\* options, never a second Notice.
DetailsNoticeCount == IF bepStatus \in {"incomplete", "missing", "error"} THEN 1 ELSE 0
\* Notice.svelte hides tone icons from assistive technology. Neutral
\* missing-data notices have no live role, even on the Details tab.
DetailsAnnounces == bepStatus \in {"incomplete", "error"} /\ active = "Details"

\* BuildMetricsDetails renders its heading only when BEP data exists or is loading.
ShowsMetricsHeading == HasBepData \/ loading
MetricsBody ==
    IF ~ShowsMetricsHeading THEN "none"
    ELSE IF HasBepData /\ hasMetrics THEN "groups"
    ELSE IF HasBepData THEN "empty"
    ELSE "loading"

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

NoLiveRegionOnAll == active = "All" => ~DetailsAnnounces

NoOrphanMetricsHeading == (~HasBepData /\ ~loading) => ~ShowsMetricsHeading

MetricsBodyMatchesHeading ==
    ShowsMetricsHeading <=> (MetricsBody \in {"groups", "empty", "loading"})

IncompleteKeepsPartialMetrics ==
    (bepStatus = "incomplete" /\ hasMetrics) => (DetailsNoticeCount = 1 /\ MetricsBody = "groups")
=============================================================================
