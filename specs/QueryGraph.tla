------------------------------ MODULE QueryGraph ------------------------------
\* QueryView owns the SVG URL for one DOT result. Two results may contain
\* identical DOT. Zero denotes disposal. GraphRenderer checks late callbacks.
VARIABLES result, graph, rendering, urls
vars == <<result, graph, rendering, urls>>
Init == result = 1 /\ graph \in BOOLEAN /\ rendering = graph /\ urls = {}

Layout == rendering' = (graph' /\ result' # 0 /\ urls' = {})
Switch == /\ graph' = ~graph /\ UNCHANGED <<result, urls>> /\ Layout
\* A failed layout leaves Graph open without a URL until the next switch.
Reply == /\ rendering /\ rendering' = FALSE /\ UNCHANGED <<result, graph>>
         /\ urls' \in {urls, urls \cup {result}}
Replace(next) == /\ next # result /\ result' = next /\ UNCHANGED graph
                 /\ urls' = urls \ {result} /\ Layout
Next == IF result = 0 THEN UNCHANGED vars
        ELSE Switch \/ Reply \/ Replace(2) \/ Replace(0)
Spec == Init /\ [][Next]_vars

CurrentURL == urls \subseteq {result} /\ (result = 0 => urls = {})
OnDemand == rendering => graph /\ result # 0 /\ urls = {}
Reuse == [][urls # {} /\ UNCHANGED result => UNCHANGED urls /\ ~rendering']_vars
Retry == [][~graph /\ graph' /\ urls = {} => rendering']_vars
=============================================================================
