---------------------------- MODULE QueryEditor ----------------------------
\* QueryView holds a persistent Builder tree and, only in Code mode, a draft.
\* A/B stand for two distinguishable expression contents. "bad" represents
\* Builder serialization failure or a draft that fails parsing/validation.
\* Equivalence stands for codeDiverged's normalized comparison.
\* A query-only function may survive a switch to a kind that cannot run it.
Texts == {"A","B","bad","queryOnly"}
FitsKind(expr,k) == expr # "bad" /\ (expr # "queryOnly" \/ k = "query")
Kinds == {"query","cquery","aquery"}
Views(k) == IF k = "query" THEN {"raw","graph"} ELSE {"raw","table"}
VARIABLES tree, draft, error, kind, view, options, buildFlags, env, autorun
Options == {"noImplicit","noTool","transitions"}
Fields == <<tree,draft,error,kind,view>>
vars == <<tree,draft,error,kind,view,options,buildFlags,env,autorun>>
\* Start at first display. An autorun asks the Query controller to run if
\* available. Only a browser with the preview IPC installed can request it.
Preview == env.requested /\ ~env.tauri
Init == /\ env \in [requested: BOOLEAN, tauri: BOOLEAN]
        /\ tree = "A" /\ draft = "A" /\ error = FALSE /\ kind = "query"
        /\ autorun = Preview /\ view = (IF Preview THEN "graph" ELSE "raw")
        /\ options = {"noImplicit"} /\ buildFlags = "blank"
EditTree(v) == draft = "none" /\ tree' = v /\ UNCHANGED <<draft,error,kind,view>>
ToCode == draft = "none" /\ tree # "bad" /\ draft' = tree /\ error' = FALSE /\ UNCHANGED <<tree,kind,view>>
EditCode(v) == draft # "none" /\ draft' = v /\ error' = FALSE /\ UNCHANGED <<tree,kind,view>>
ToBuilder == draft # "none" /\ draft # tree /\ UNCHANGED <<kind,view>>
             /\ IF ~FitsKind(draft, kind) THEN error' = TRUE /\ UNCHANGED <<tree,draft>>
                ELSE tree' = draft /\ draft' = "none" /\ error' = FALSE
\* Switching back with unchanged normalized text uses the same path as discarding a draft.
Revert == draft # "none" /\ draft' = "none" /\ error' = FALSE /\ UNCHANGED <<tree,kind,view>>
Example(v) == tree' = v /\ draft' = (IF draft = "none" THEN "none" ELSE v)
              /\ error' = FALSE /\ UNCHANGED <<kind,view>>
TraceProducer == kind = "aquery" /\ view = "table"
                 /\ draft' = "B" /\ error' = FALSE /\ UNCHANGED <<tree,kind,view>>
SelectKind(k) == kind # k /\ kind' = k /\ error' = FALSE
                 /\ view' = (IF k = "query" THEN "raw" ELSE "table")
                 /\ UNCHANGED <<tree,draft>>
ChooseView(v) == v \in Views(kind) /\ view' = v /\ UNCHANGED <<tree,draft,error,kind>>
EditorStep == ToCode \/ ToBuilder \/ Revert \/ TraceProducer
        \/ (\E v \in Texts : EditTree(v) \/ EditCode(v))
        \/ (\E k \in Kinds : SelectKind(k)) \/ (\E v \in Views(kind) : ChooseView(v))
LoadExample(v) == Example(v) /\ options' = {"noImplicit"} /\ UNCHANGED buildFlags
                  /\ autorun' = Preview
VisibleOptions == CASE kind = "query" -> {"noImplicit", "noTool"}
                    [] kind = "cquery" -> {"transitions"}
                    [] OTHER -> {}
Toggle(o) == o \in VisibleOptions
             /\ options' = (IF o \in options THEN options \ {o} ELSE options \cup {o})
             /\ UNCHANGED <<Fields,buildFlags>>
EditFlags(f) == kind # "query" /\ buildFlags' = f /\ UNCHANGED <<Fields,options>>
Edit == (EditorStep /\ UNCHANGED <<options,buildFlags>>)
        \/ (\E o \in Options : Toggle(o)) \/ (\E f \in {"blank","args"} : EditFlags(f))
Next == UNCHANGED env /\ ((Edit /\ autorun' = FALSE) \/ (\E v \in {"A","B"} : LoadExample(v)))
Spec == Init /\ [][Next]_vars
BrowserOnly == autorun => env.requested /\ ~env.tauri
\* queryInputs sends only applicable fields. A kind switch preserves the drafts.
Request == [kind |-> kind, expr |-> IF draft = "none" THEN tree ELSE draft,
            options |-> options \cap VisibleOptions,
            flags |-> IF kind = "query" THEN "blank" ELSE buildFlags]
RequestOptions == /\ Request.flags = (IF kind = "query" THEN "blank" ELSE buildFlags)
                  /\ ("transitions" \in Request.options) = (kind = "cquery" /\ "transitions" \in options)
                  /\ \A o \in {"noImplicit", "noTool"} :
                      (o \in Request.options) = (kind = "query" /\ o \in options)
ViewKeepsRequest == [][kind' = kind /\ view' # view => UNCHANGED Request]_vars
ValidEditor == tree \in Texts /\ draft \in Texts \cup {"none"} /\ view \in Views(kind)
               /\ (error => ~FitsKind(draft, kind))
FailedConversionPreservesBoth == [][ToBuilder /\ ~FitsKind(draft, kind) => UNCHANGED <<tree,draft>>]_vars
ChangeKindPreservesWork == [][kind' # kind => UNCHANGED <<tree,draft,options,buildFlags>>]_vars
BuilderRunnable == draft = "none" /\ FitsKind(tree, kind)
KindSwitchRevalidatesBuilder == [][(draft = "none" /\ tree = "queryOnly" /\ kind' # kind) =>
                                  BuilderRunnable' = (kind' = "query")]_vars
ExampleKeepsBuildFlags == [][(\E v \in {"A","B"} : LoadExample(v)) => UNCHANGED buildFlags]_vars
EditingCodePreservesBuilder == [][draft' # "none" /\ ~(\E v \in {"A","B"} : LoadExample(v))
                                 => tree' = tree]_vars
=============================================================================
