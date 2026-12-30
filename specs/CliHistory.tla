---------------------------- MODULE CliHistory -----------------------------
\* One saved invocation per workspace and one missing ID. Rows stand for
\* the saved data used by list, Analytics, detail and artifact reads.
WorkspaceIds == {"left", "right"}
InvocationIds == {"A", "B", "missing"}
WorkspaceOf == [id \in {"A", "B"} |-> IF id = "A" THEN "left" ELSE "right"]
HistoryPages == {"analytics", "invocations", "invocation"}
Destinations == [workspace : WorkspaceIds, page : HistoryPages]
NoDestination == [workspace |-> "none", page |-> "workspace"]
InvalidUri == [workspace |-> "none", page |-> "invalid"]
Uris == Destinations \cup {InvalidUri}
Readiness == {"current", "missing", "obsolete", "unsafe"}
Reply(status, rows) == [status |-> status, rows |-> rows]
Error == Reply("error", {})

VARIABLES store, workspaces, executionWorkspace, pending, displayed, reply
vars == <<store, workspaces, executionWorkspace, pending, displayed, reply>>

Init ==
    /\ store \in Readiness
    /\ workspaces \in SUBSET WorkspaceIds
    /\ executionWorkspace \in workspaces \cup {"none"}
    /\ pending = NoDestination
    /\ displayed = NoDestination
    /\ reply = Reply("none", {})

SavedRows(ws) ==
    {id \in DOMAIN WorkspaceOf : WorkspaceOf[id] = ws}

\* GUI's saved-data projection for one explicit Workspace ID.
GuiRows(ws) ==
    IF store = "current" /\ ws \in workspaces THEN Reply("ok", SavedRows(ws)) ELSE Error

ReadRows(ws, ids) ==
    LET rows == ids \cap SavedRows(ws)
    IN IF store = "current" /\ ws \in workspaces /\ (ids = InvocationIds \/ rows # {})
    THEN Reply("ok", rows)
    ELSE Error

CliRead(ws, ids) ==
    /\ reply' = ReadRows(ws, ids)
    /\ UNCHANGED <<store, workspaces, executionWorkspace, pending, displayed>>

\* A direct launch or the private per-user Unix socket may deliver a URI
\* before the frontend listens. Rust stores the latest URI as received.
Deliver(uri) ==
    /\ pending' = uri
    /\ UNCHANGED <<store, workspaces, executionWorkspace, displayed, reply>>

Take ==
    /\ pending # NoDestination
    /\ displayed' = IF pending \in Destinations /\ store = "current" /\ pending.workspace \in workspaces
                    THEN pending ELSE displayed
    /\ pending' = NoDestination
    /\ UNCHANGED <<store, workspaces, executionWorkspace, reply>>

Read == \E ws \in WorkspaceIds :
    CliRead(ws, InvocationIds) \/ (\E id \in InvocationIds : CliRead(ws, {id}))
Open == \E uri \in Uris : Deliver(uri)
Next == Read \/ Open \/ Take
Spec == Init /\ [][Next]_vars

UsesGuiScope == [][\A ws \in WorkspaceIds, ids \in {InvocationIds} \cup {{id} : id \in InvocationIds} :
    LET gui == GuiRows(ws)
    IN CliRead(ws, ids) =>
        IF ids = InvocationIds THEN reply' = gui
        ELSE IF ids \subseteq gui.rows THEN reply' = Reply("ok", ids)
        ELSE reply' = Error]_vars

\* Logical saved data only. SQLite may manage WAL sidecars.
NoStoreChanges == [][UNCHANGED <<store, workspaces>>]_vars
NoExecutionRegistration == [][UNCHANGED executionWorkspace]_vars

LatestUri == [][\A uri \in Uris :
    Deliver(uri) => /\ UNCHANGED displayed
                    /\ pending' = uri]_vars

\* Replacement must remain possible even for a URI that Take will reject.
CanReplacePending == \A uri \in Uris : ENABLED (Deliver(uri) /\ pending' = uri)

HistoryOnly == displayed \in Destinations \cup {NoDestination}

SingleHistoryVisit == [][displayed' # displayed \/ Take =>
    /\ pending # NoDestination
    /\ IF pending \in Destinations /\ GuiRows(pending.workspace).status = "ok"
       THEN displayed' = pending ELSE UNCHANGED displayed
    /\ pending' = NoDestination]_vars
=============================================================================
