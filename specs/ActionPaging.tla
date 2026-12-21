----------------------------- MODULE ActionPaging -----------------------------
EXTENDS Integers, Sequences
\* Graph::rows and TargetActions.more page through one ActionGraphContainer. Each summary carries its source
\* graph and zero-based index. The first page arrives with the graph.
Size == 100
Min(a,b) == IF a < b THEN a ELSE b
Page(g,offset,n) == [i \in 1..Min(Size,n-offset) |-> <<g,offset+i-1>>]

VARIABLES graph, total, rows, loading, error, pending
vars == <<graph,total,rows,loading,error,pending>>
Init == /\ graph = 1 /\ total \in {0,99,100,101,200,201}
        /\ rows = Page(graph,0,total)
        /\ loading = FALSE /\ error = FALSE /\ pending = {}

\* Show more targets the next index. A producer can require multiple pages.
Request(g,offset,goal) == [id |-> g, start |-> offset, through |-> goal]
More == /\ ~loading /\ Len(rows) < total
        /\ \E goal \in {Len(rows),total-1} :
             pending' = pending \cup {Request(graph,Len(rows),goal)}
        /\ loading' = TRUE /\ error' = FALSE /\ UNCHANGED <<graph,total,rows>>

Reply(r,result) ==
    /\ r \in pending /\ UNCHANGED <<graph,total>>
    /\ LET rest == pending \ {r} IN
       IF r.id # graph THEN /\ pending' = rest /\ UNCHANGED <<rows,loading,error>>
       ELSE /\ error' = (result = "failure")
            /\ rows' = IF result = "ok" THEN rows \o Page(r.id,r.start,total) ELSE rows
            /\ loading' = (result = "ok" /\ Len(rows') <= r.through)
            /\ pending' = IF loading' THEN rest \cup {Request(graph,Len(rows'),r.through)}
                          ELSE rest

Replace == /\ graph = 1 /\ graph' = 2 /\ rows' = Page(graph',0,total)
           /\ loading' = FALSE /\ error' = FALSE /\ UNCHANGED <<pending,total>>
Finish == \E r \in pending, result \in {"ok","failure","empty"} : Reply(r,result)
Next == More \/ Finish \/ Replace \/ (pending = {} /\ Len(rows) = total /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Finish)

Prefix == /\ Min(Size,total) <= Len(rows) /\ Len(rows) <= total /\ (Len(rows) = total \/ Len(rows) % Size = 0)
          /\ \A i \in DOMAIN rows : rows[i] = <<graph,i-1>>
SingleFlight ==
    LET active == {r \in pending : r.id = graph} IN
    IF loading THEN
        /\ ~error
        /\ \E r \in active : /\ active = {r}
                             /\ r.start = Len(rows)
                             /\ r.through \in r.start..(total-1)
    ELSE active = {}
PageResult == [][\A r \in pending \ pending' : r.id = graph =>
    IF Len(rows') > Len(rows)
    THEN /\ Len(rows') = Min(total,Len(rows)+Size)
         /\ loading' = (r.through >= Len(rows'))
    ELSE /\ UNCHANGED rows /\ ~loading']_vars
StaleIgnored == [][(\E r \in pending \ pending' : r.id # graph) =>
                    UNCHANGED <<rows,loading,error>>]_vars
Settles == loading ~> ~loading
=============================================================================
