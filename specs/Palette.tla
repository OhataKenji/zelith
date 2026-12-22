------------------------------ MODULE Palette ------------------------------
EXTENDS Naturals

\* Lower row numbers are newer. The fourth row is outside Quick Open.
Rows == 1..4
Recent == 1..3
VARIABLES command, matches, idQuery, ids, cursor, results
vars == <<command, matches, idQuery, ids, cursor, results>>

Init == /\ command \in [Rows -> {"build", "run"}]
        /\ idQuery \in BOOLEAN
        /\ ids \in SUBSET Rows
        /\ matches \in SUBSET Recent /\ (ids \cap Recent) \subseteq matches
        /\ cursor = 1
        /\ results = IF idQuery THEN ids ELSE {}

Step == /\ cursor \in Recent
        /\ results' = IF cursor \in matches /\
                         (\A i \in results : i >= cursor \/ command[i] # command[cursor])
                      THEN results \cup {cursor} ELSE results
        /\ cursor' = cursor + 1
        /\ UNCHANGED <<command, matches, idQuery, ids>>

Spec == Init /\ [][Step \/ (cursor = 4 /\ UNCHANGED vars)]_vars

\* Before the display limit, individual ID hits survive command deduplication.
Latest == results = (IF idQuery THEN ids ELSE {}) \cup
    {i \in matches : i < cursor /\
        (\A j \in matches \cap (1..(i-1)) : command[j] # command[i])}
=============================================================================
