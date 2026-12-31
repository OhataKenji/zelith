------------------------- MODULE BuildMetricsMerge -------------------------
\* src-tauri/src/bep.rs: multi-frame BuildMetrics projection and bounded merge
\* under DISPLAY_LIMIT. ActionSummary is one message. Only the artifact and
\* remote cache groups merge independently.
EXTENDS Naturals, FiniteSets

Limit == 4
\* {} means absent. The message and each populated field cost one unit.
DefaultSummary == {"ActionSummary"}
Fields == {"actions_executed", "runner_count", "action_cache_statistics"}
Summaries == {DefaultSummary \cup fields : fields \in SUBSET Fields}
GroupNames == {"artifacts", "remote"}

VARIABLES summary, groups, size, truncated
vars == <<summary, groups, size, truncated>>

Init ==
    /\ summary = {}
    /\ groups = {}
    /\ size = 0
    /\ truncated = FALSE

\* Unrelated targets/tests/options consume remaining display budget.
ConsumeBudget ==
    /\ size < Limit
    /\ size' = size + 1
    /\ UNCHANGED <<summary, groups, truncated>>

ReplacementSize(incoming) == size - Cardinality(summary) + Cardinality(incoming)

\* A default message is recorded only if no summary has arrived yet.
ReceiveActionSummary(incoming) ==
    /\ incoming \in Summaries
    /\ IF incoming = DefaultSummary /\ summary # {} THEN
            UNCHANGED vars
       ELSE IF ReplacementSize(incoming) <= Limit THEN
            /\ summary' = incoming
            /\ size' = ReplacementSize(incoming)
            /\ UNCHANGED <<groups, truncated>>
       ELSE
            /\ truncated' = TRUE
            /\ UNCHANGED <<summary, groups, size>>

\* A BuildMetrics frame with a non-empty subset of CacheMetrics groups arrives.
\* Mirrors CacheMetrics::merge_from followed by bounded replace.
ReceiveCacheMetrics(incoming) ==
    /\ incoming \in SUBSET GroupNames
    /\ incoming # {}
    /\ LET merged == groups \cup incoming
           candidate == size + Cardinality(merged \ groups)
       IN IF candidate <= Limit THEN
            /\ groups' = merged
            /\ size' = candidate
            /\ UNCHANGED <<summary, truncated>>
          ELSE
            /\ truncated' = TRUE
            /\ UNCHANGED <<summary, groups, size>>

Next ==
    \/ ConsumeBudget
    \/ \E s \in Summaries : ReceiveActionSummary(s)
    \/ \E g \in SUBSET GroupNames : g # {} /\ ReceiveCacheMetrics(g)

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ summary \in Summaries \cup {{}}
    /\ groups \subseteq GroupNames
    /\ size \in 0..Limit
    /\ truncated \in BOOLEAN

BudgetInvariant == Cardinality(summary) + Cardinality(groups) <= size /\ size <= Limit

TruncatedMonotone == [][truncated => truncated']_vars

SummaryReplacement ==
    \A s \in Summaries :
        IF summary # {} /\ s = DefaultSummary THEN
            ENABLED (ReceiveActionSummary(s) /\ UNCHANGED vars)
        ELSE ReplacementSize(s) <= Limit =>
            ENABLED (ReceiveActionSummary(s) /\ summary' = s /\ UNCHANGED <<groups, truncated>>)

MergedGroupsMonotone == [][groups \subseteq groups']_vars

\* A silently dropped write would stutter. Check the action for each
\* oversized input directly, including when the flag is already set.
RejectedWriteMarksTruncated ==
    /\ \A s \in Summaries :
        ReplacementSize(s) > Limit =>
          ENABLED (ReceiveActionSummary(s) /\ truncated' /\ UNCHANGED <<summary, groups, size>>)
    /\ \A g \in SUBSET GroupNames :
        size + Cardinality(g \ groups) > Limit =>
          ENABLED (ReceiveCacheMetrics(g) /\ truncated' /\ UNCHANGED <<summary, groups, size>>)
=============================================================================
