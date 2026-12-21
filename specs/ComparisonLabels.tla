--------------------------- MODULE ComparisonLabels ---------------------------
EXTENDS Naturals, FiniteSets
\* Exclude the current and running invocations from comparison candidates. A/B share an
\* eight-character prefix, C has a distinct prefix. Each row has one caption.
Ids == {"A","B","C"}
VARIABLES caption, shown
vars == <<caption,shown>>
Init == /\ caption \in [Ids -> {"build","test"}] /\ shown = {}
Short(i) == <<caption[i], IF i = "C" THEN "unique" ELSE "shared">>
Label(i) == IF Cardinality({j \in shown : Short(i) = Short(j)}) > 1
            THEN <<caption[i],i>> ELSE Short(i)
Next == /\ shown' \in SUBSET Ids /\ UNCHANGED caption
Spec == Init /\ [][Next]_vars
Unambiguous == \A i \in shown : {j \in shown : Label(j) = Label(i)} = {i}
Compact == \A i \in shown : (\A j \in shown \ {i} : Short(i) # Short(j)) => Label(i) = Short(i)
=============================================================================
