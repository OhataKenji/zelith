---------------------------- MODULE QueryEditor ----------------------------
\* QueryView holds a persistent Builder tree and, only in Code mode, a draft.
\* A/B stand for two distinguishable expression contents. "bad" represents
\* Builder serialization failure or a draft that fails parsing/validation.
\* Equivalence stands for codeDiverged's normalized comparison.
Texts == {"A","B","bad"}
Kinds == {"query","cquery","aquery"}
Views(k) == IF k = "query" THEN {"raw","graph"} ELSE {"raw","table"}
VARIABLES tree, draft, error, kind, view, options, buildFlags
Options == {"noImplicit","noTool","transitions"}
Fields == <<tree,draft,error,kind,view>>
vars == <<tree,draft,error,kind,view,options,buildFlags>>
Init == tree = "A" /\ draft = "none" /\ error = FALSE /\ kind = "query" /\ view = "raw"
        /\ options = {"noImplicit"} /\ buildFlags = "blank"
EditTree(v) == draft = "none" /\ tree' = v /\ UNCHANGED <<draft,error,kind,view>>
ToCode == draft = "none" /\ tree # "bad" /\ draft' = tree /\ error' = FALSE /\ UNCHANGED <<tree,kind,view>>
EditCode(v) == draft # "none" /\ draft' = v /\ error' = FALSE /\ UNCHANGED <<tree,kind,view>>
ToBuilder == draft # "none" /\ UNCHANGED <<kind,view>>
             /\ IF draft = "bad" THEN error' = TRUE /\ UNCHANGED <<tree,draft>>
                ELSE tree' = draft /\ draft' = "none" /\ error' = FALSE
Revert == draft # "none" /\ draft' = "none" /\ error' = FALSE /\ UNCHANGED <<tree,kind,view>>
Example(v) == tree' = v /\ draft' = "none" /\ error' = FALSE /\ UNCHANGED <<kind,view>>
TraceProducer(f) == draft' = "B" /\ error' = FALSE /\ kind' = "aquery" /\ view' = "table" /\ buildFlags' = f /\ UNCHANGED <<tree,options>>
SelectKind(k) == kind # k /\ kind' = k /\ error' = FALSE
                 /\ view' = (IF k = "query" THEN "raw" ELSE "table")
                 /\ UNCHANGED <<tree,draft>>
ChooseView(v) == v \in Views(kind) /\ view' = v /\ UNCHANGED <<tree,draft,error,kind>>
EditorStep == ToCode \/ ToBuilder \/ Revert
        \/ (\E v \in Texts : EditTree(v) \/ EditCode(v))
        \/ (\E k \in Kinds : SelectKind(k)) \/ (\E v \in Views(kind) : ChooseView(v))
LoadExample(v) == Example(v) /\ options' = {"noImplicit"} /\ UNCHANGED buildFlags
Toggle(o) == (o # "transitions" \/ kind = "cquery")
             /\ options' = (IF o \in options THEN options \ {o} ELSE options \cup {o})
             /\ UNCHANGED <<Fields,buildFlags>>
EditFlags(f) == kind # "query" /\ buildFlags' = f /\ UNCHANGED <<Fields,options>>
Next == (EditorStep /\ UNCHANGED <<options,buildFlags>>)
        \/ (\E f \in {"blank","args"} : TraceProducer(f))
        \/ (\E v \in {"A","B"} : LoadExample(v))
        \/ (\E o \in Options : Toggle(o)) \/ (\E f \in {"blank","args"} : EditFlags(f))
Spec == Init /\ [][Next]_vars
ValidEditor == tree \in Texts /\ draft \in Texts \cup {"none"} /\ view \in Views(kind)
               /\ (error => draft = "bad")
FailedConversionPreservesBoth == [][ToBuilder /\ draft = "bad" => UNCHANGED <<tree,draft>>]_vars
ChangeKindPreservesWork == [][(\E k \in Kinds : SelectKind(k)) => UNCHANGED <<tree,draft>>]_vars
TraceProducerReplacesWork == [][(\E f \in {"blank","args"} : TraceProducer(f)) =>
                                  draft' = "B" /\ error' = FALSE /\ kind' = "aquery"
                                  /\ view' = "table" /\ buildFlags' \in {"blank","args"}
                                  /\ tree' = tree /\ options' = options]_vars
ExampleKeepsBuildFlags == [][(\E v \in {"A","B"} : LoadExample(v)) => UNCHANGED buildFlags]_vars
EditingCodePreservesBuilder == [][draft' # "none" => tree' = tree]_vars
=============================================================================
