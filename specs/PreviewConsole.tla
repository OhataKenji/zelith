--------------------------- MODULE PreviewConsole ---------------------------
EXTENDS Integers, Sequences
\* One decoded write on an owned writable console. Echo tokens stand for
\* literal text, BS-space-BS, CRLF or caret plus control letter and CRLF.
Chars == {"x","emoji","del","C","D","cr","lf"}
Endings == {"C","D","cr","lf"}
VARIABLES pending, text, pos, input, echo, exit, owned, ack
vars == <<pending,text,pos,input,echo,exit,owned,ack>>
\* Two independent decoders. A partial scalar is silent until completion.
\* One scalar is then edited as one token even if it uses two UTF-16 units.
Init == /\ pending = {}
        /\ text \in UNION {[1..n -> Chars] : n \in 0..3}
        /\ pos = 0 /\ input \in {<<>>,<<"emoji">>} /\ echo = <<>>
        /\ exit = -1 /\ owned = TRUE /\ ack = -1
Split(i) == /\ (i = 2 \/ (Len(text) > 0 /\ text[1] = "emoji"))
            /\ i \notin pending /\ ack = -1 /\ pos = 0
            /\ pending' = pending \cup {i}
            /\ UNCHANGED <<text,pos,input,echo,exit,owned,ack>>
Edit == /\ ack = -1 /\ pos < Len(text) /\ exit = -1
        /\ LET c == text[pos+1] IN
           /\ 1 \in pending => c = "emoji"
           /\ pending' = pending \ {1}
           /\ pos' = pos+1
           /\ input' = CASE c = "del" -> SubSeq(input,1,Len(input)-1)
                            [] c \in Endings -> input
                            [] OTHER -> Append(input,c)
           /\ echo' = Append(echo,IF c \in {"cr","lf"} THEN "newline" ELSE c)
           /\ exit' = CASE c \in {"C","D"} -> 130
                           [] c \in {"cr","lf"} -> 0
                           [] OTHER -> -1
        /\ UNCHANGED <<text,owned,ack>>
\* Save the interpreter result as a witness even when finishOwned deletes it.
Commit == /\ ack = -1 /\ (pos = Len(text) \/ exit # -1)
          /\ ack' = Len(text) /\ owned' = (exit = -1)
          /\ UNCHANGED <<pending,text,pos,input,echo,exit>>
Next == (\E i \in {1,2} : Split(i)) \/ Edit \/ Commit \/ (ack # -1 /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
FirstEnd == /\ Len(echo) = pos /\ Len(input) <= pos+1
            /\ \A i \in 1..pos : text[i] \in Endings => i = pos /\ exit # -1
            /\ exit = 130 => pos > 0 /\ text[pos] \in {"C","D"}
            /\ exit = 0 => pos > 0 /\ text[pos] \in {"cr","lf"}
Acknowledged == ack # -1 =>
                /\ ack = Len(text) /\ owned = (exit = -1)
                /\ owned => pos = Len(text)
Complete == [][(pos' > pos /\ 1 \in pending) =>
                 /\ pending' = pending \ {1}
                 /\ input' = Append(input,"emoji")
                 /\ echo' = Append(echo,"emoji")]_vars
DeleteOne == [][(pos' > pos /\ text[pos'] = "del") =>
                   Len(input') = (IF input = <<>> THEN 0 ELSE Len(input)-1)]_vars
=============================================================================
