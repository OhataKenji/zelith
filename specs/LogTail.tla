---- MODULE LogTail ----
EXTENDS Naturals, Sequences

\* A, B stand for ASCII, L for a leading byte, C for a continuation.
Limit == 4
Chunks == {<<>>, <<"A">>, <<"B">>, <<"L","C","C">>, <<"A","L","C","C","B","A">>}
VARIABLES ring, reference
vars == <<ring, reference>>
Init == ring = <<>> /\ reference = <<>>

Suffix(s, n) == IF Len(s) <= n THEN s ELSE SubSeq(s, Len(s)-n+1, Len(s))
Display(s) ==
    LET starts == {i \in 1..Len(s) : s[i] # "C"}
    IN IF starts = {} THEN <<>>
       ELSE SubSeq(s, CHOOSE i \in starts : \A j \in starts : i <= j, Len(s))

\* Drain before appending. The reference trims complete text after each write.
AddChunk(chunk) ==
    LET bytes == Suffix(chunk, Limit)
    IN /\ ring' = Suffix(ring, Limit-Len(bytes)) \o bytes
       /\ reference' = Display(Suffix(reference \o chunk, Limit))

Next == \E chunk \in Chunks : AddChunk(chunk)
Spec == Init /\ [][Next]_vars
Bounded == Len(ring) <= Limit
SameText == Display(ring) = reference
====
