------------------------- MODULE BuildMetricsMerge -------------------------
\* src-tauri/src/bep.rs: multi-frame BuildMetrics projection and bounded merge
\* under DISPLAY_LIMIT. Models runner_counts (none | empty | nonEmpty), the
\* three atomic CacheMetrics groups (local, artifacts, remote), the tracked
\* JSON budget, and the monotone truncated flag.
EXTENDS Naturals

Limit == 4
RunnerStates == {"none", "empty", "nonEmpty"}
GroupNames == {"local", "artifacts", "remote"}

VARIABLES runnerCounts, groups, size, truncated
vars == <<runnerCounts, groups, size, truncated>>

RunnerCost(r) == IF r = "none" THEN 0 ELSE 1

\* Each recorded group costs 1 unit and runnerCounts costs 1 unit when present,
\* plus optional unrelated BEP payload growth (ConsumeBudget) up to Limit.
Init ==
    /\ runnerCounts = "none"
    /\ groups = {}
    /\ size = 0
    /\ truncated = FALSE

\* Unrelated targets/tests/options consume remaining display budget.
ConsumeBudget ==
    /\ size < Limit
    /\ size' = size + 1
    /\ UNCHANGED <<runnerCounts, groups, truncated>>

\* A BuildMetrics frame with an ActionSummary arrives.
\* Mirrors keep_existing_runners: an empty incoming runner_count never wipes
\* an already non-empty runnerCounts.
ReceiveRunners(incoming) ==
    /\ incoming \in {"empty", "nonEmpty"}
    /\ LET keepExisting == incoming = "empty" /\ runnerCounts = "nonEmpty"
           delta == IF keepExisting THEN 0
                    ELSE RunnerCost(incoming) - RunnerCost(runnerCounts)
           candidate == size + delta
       IN IF keepExisting THEN
            UNCHANGED vars
          ELSE IF candidate <= Limit THEN
            /\ runnerCounts' = incoming
            /\ size' = candidate
            /\ UNCHANGED <<groups, truncated>>
          ELSE
            /\ truncated' = TRUE
            /\ UNCHANGED <<runnerCounts, groups, size>>

\* A BuildMetrics frame with a non-empty subset of CacheMetrics groups arrives.
\* Mirrors CacheMetrics::merge_from followed by bounded replace.
ReceiveCacheMetrics(incoming) ==
    /\ incoming \in SUBSET GroupNames
    /\ incoming # {}
    /\ LET merged == groups \cup incoming
           added == merged \ groups
           delta == IF "local" \in added THEN 1 ELSE 0
                  + IF "artifacts" \in added THEN 1 ELSE 0
                  + IF "remote" \in added THEN 1 ELSE 0
           candidate == size + delta
       IN IF candidate <= Limit THEN
            /\ groups' = merged
            /\ size' = candidate
            /\ UNCHANGED <<runnerCounts, truncated>>
          ELSE
            /\ truncated' = TRUE
            /\ UNCHANGED <<runnerCounts, groups, size>>

Next ==
    \/ ConsumeBudget
    \/ \E r \in {"empty", "nonEmpty"} : ReceiveRunners(r)
    \/ \E g \in SUBSET GroupNames : g # {} /\ ReceiveCacheMetrics(g)

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ runnerCounts \in RunnerStates
    /\ groups \subseteq GroupNames
    /\ size \in 0..Limit
    /\ truncated \in BOOLEAN

BudgetInvariant == size <= Limit

TruncatedMonotone == [][truncated => truncated']_vars

NonEmptyRunnersPreserved ==
    [][runnerCounts = "nonEmpty" => runnerCounts' = "nonEmpty"]_vars

MergedGroupsMonotone == [][groups \subseteq groups']_vars

RejectedWriteMarksTruncated ==
    [][(runnerCounts' = runnerCounts /\ groups' = groups /\ size' = size /\ ~truncated)
        => (truncated' \/ UNCHANGED vars)]_vars
=============================================================================
