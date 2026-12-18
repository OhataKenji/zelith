----------------------------- MODULE ActionDetail -----------------------------
EXTENDS Naturals
\* Two representative rows, one on each page. Tokens distinguish successive
\* mounts of the same {#await} block. Closing it cannot cancel Rust work.
Rows == {0,100}
Tokens == {1,2}
VARIABLES graph, visible, mounted, pending, shown
vars == <<graph,visible,mounted,pending,shown>>
Init == /\ graph = 1 /\ visible = {0}
        /\ mounted = {} /\ pending = {} /\ shown = {}

AppendPage == /\ visible # Rows /\ visible' = Rows
              /\ UNCHANGED <<graph,mounted,pending,shown>>
Replace == /\ graph = 1 /\ graph' = 2 /\ visible' = {0}
           /\ mounted' = {} /\ shown' = {} /\ UNCHANGED pending

\* Manual expansion or producer reveal. One invocation resolves both
\* Graph::detail and its inputs, even when the input list starts collapsed.
Open(i) ==
    /\ i \in visible /\ \A m \in mounted : m.row # i
    /\ \E t \in Tokens :
        /\ \A m \in mounted \cup pending : m.token # t
        /\ LET job == [id |-> graph,row |-> i,token |-> t] IN
           /\ mounted' = mounted \cup {job} /\ pending' = pending \cup {job}
    /\ UNCHANGED <<graph,visible,shown>>
Close(m) == /\ m \in mounted /\ mounted' = mounted \ {m}
            /\ shown' = {s \in shown : s.job # m}
            /\ UNCHANGED <<graph,visible,pending>>

Reply(job,outcome) ==
    /\ job \in pending /\ pending' = pending \ {job}
    /\ LET payload == [job |-> job, outcome |-> outcome,
                       detail |-> IF outcome = "failed" THEN {} ELSE {job},
                       inputs |-> IF outcome = "ok" THEN {job} ELSE {}] IN
       shown' = IF job \in mounted THEN shown \cup {payload} ELSE shown
    /\ UNCHANGED <<graph,visible,mounted>>
Finish(t) == \E j \in pending, o \in {"ok","badInputs","failed"} :
                 j.token = t /\ Reply(j,o)
Next == AppendPage \/ Replace \/ (\E i \in visible : Open(i))
        \/ (\E m \in mounted : Close(m)) \/ (\E t \in Tokens : Finish(t))
Spec == Init /\ [][Next]_vars /\ (\A t \in Tokens : WF_vars(Finish(t)))

OnlyOpen == /\ \A m \in mounted : /\ m.id = graph /\ m.row \in visible
                                 /\ {j \in mounted : j.row = m.row} = {m}
            /\ {s.job : s \in shown} = mounted \ pending
Paired == \A s \in shown :
    CASE s.outcome = "failed" -> s.detail = {} /\ s.inputs = {}
      [] s.outcome = "badInputs" -> s.detail = {s.job} /\ s.inputs = {}
      [] OTHER -> s.detail = {s.job} /\ s.inputs = {s.job}
Lazy == [][pending' \ pending = mounted' \ mounted]_vars
StaleIgnored == [][(pending \ pending') \ mounted # {} => UNCHANGED shown]_vars
Settles == \A t \in Tokens :
    (\E j \in pending : j.token = t) ~> (\A j \in pending : j.token # t)
=============================================================================
