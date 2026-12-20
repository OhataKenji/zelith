------------------------------ MODULE TestLog ------------------------------
\* Failed test-log capture (`store/events.rs`), filename-encoded storage
\* (`store.rs` / `store/database.rs`), and read-side section mapping (`detail.rs`).
\* One attempt directory with a shared per-invocation byte budget.
EXTENDS Naturals
CONSTANT LogLimit, TotalBudget, MaxLog
\* The missing configuration and the literal ID "none" must remain distinct.
Tests == [label : {"//:test"}, configuration : {"", "none"}]
VARIABLES fullFile, truncFile, savedLen, used, readSection, sync
vars == <<fullFile, truncFile, savedLen, used, readSection, sync>>

Min(a, b) == IF a <= b THEN a ELSE b

Init == /\ fullFile = [t \in Tests |-> FALSE]
        /\ truncFile = [t \in Tests |-> FALSE]
        /\ savedLen = [t \in Tests |-> 0]
        /\ used = 0 /\ sync = "idle"
        /\ readSection = [t \in Tests |-> "unread"]

\* Capture one failed TestSummary for test `t`. Duplicates, exhausted budget,
\* and I/O failures before atomic rename leave existing artifacts untouched.
Save(t) ==
    LET cap == Min(LogLimit, TotalBudget - used) IN
    /\ sync # "pending" /\ sync' = "pending"
    /\ cap > 0
    /\ ~fullFile[t] /\ ~truncFile[t]
    /\ \E src \in 0..MaxLog, expanded \in BOOLEAN :
        LET truncated == (src > cap) \/ (src > 0 /\ expanded) IN
        IF ~truncated THEN
            /\ fullFile' = [fullFile EXCEPT ![t] = TRUE]
            /\ savedLen' = [savedLen EXCEPT ![t] = src]
            /\ used' = used + src
            /\ UNCHANGED <<truncFile, readSection>>
        ELSE
            \E tail \in 0..cap :
                /\ truncFile' = [truncFile EXCEPT ![t] = TRUE]
                /\ savedLen' = [savedLen EXCEPT ![t] = tail]
                /\ used' = used + tail
                /\ UNCHANGED <<fullFile, readSection>>

\* Duplicate TestSummary or exhausted budget: no-op on disk and budget.
Skip(t) ==
    /\ (fullFile[t] \/ truncFile[t] \/ used = TotalBudget)
    /\ UNCHANGED vars

\* Read `store::test_log` -> `detail::invocation_test_log`: probe `.zst`,
\* then `.truncated.zst`, else `Section::Missing`.
Read(t) ==
    /\ readSection' = [readSection EXCEPT ![t] =
           IF fullFile[t] THEN "ok"
           ELSE IF truncFile[t] THEN "truncated"
           ELSE "missing"]
    /\ UNCHANGED <<fullFile, truncFile, savedLen, used, sync>>

\* The rename publishes and charges before directory sync. A failed
\* sync leaves the same readable log and consumes the same budget.
Sync == /\ sync = "pending" /\ sync' \in {"ok","error"}
        /\ UNCHANGED <<fullFile, truncFile, savedLen, used, readSection>>

Next == Sync \/ (\E t \in Tests : Save(t) \/ Skip(t) \/ Read(t))
Spec == Init /\ [][Next]_vars

SingleArtifact == \A t \in Tests : ~(fullFile[t] /\ truncFile[t])
RECURSIVE Retained(_)
Retained(ts) == IF ts = {} THEN 0
                ELSE LET t == CHOOSE x \in ts : TRUE
                     IN savedLen[t] + Retained(ts \ {t})
PublishedBytesCharged == Retained(Tests) = used
BudgetBounded == used <= TotalBudget
SavedBounded == \A t \in Tests : savedLen[t] <= LogLimit
SectionMatchesDisk ==
    \A t \in Tests :
        /\ (readSection[t] = "ok" => fullFile[t])
        /\ (readSection[t] = "truncated" => truncFile[t])

ReadExactTest ==
    [][\A t \in Tests : Read(t) =>
        (readSection'[t] = "missing") = ~(fullFile[t] \/ truncFile[t])]_vars

WriteOnce ==
    [][\A t \in Tests :
        /\ (fullFile[t] => fullFile'[t] /\ ~truncFile'[t] /\ savedLen'[t] = savedLen[t])
        /\ (truncFile[t] => truncFile'[t] /\ ~fullFile'[t] /\ savedLen'[t] = savedLen[t])]_vars
BudgetMonotone == [][used <= used']_vars
=============================================================================
