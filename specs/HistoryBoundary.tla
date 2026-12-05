--------------------------- MODULE HistoryBoundary ---------------------------
EXTENDS Naturals, FiniteSets

Owners == {"current", "sibling"}
SavedRows == {<<"shared", "sibling">>, <<"saved", "current">>}
LiveRows == {<<"shared", "current">>, <<"live", "current">>}
DiagnosticRows == {<<"failed", "current">>}
OffListSaved == {<<"off-list", "current">>, <<"off-list", "sibling">>}
UnknownOwner == <<"off-list", "unknown">>
NoSelection == <<"none", "none">>
DetailValues == {"pending", "complete", "error"}

VARIABLES day, selection, selectionKind, execution, detailFor, detailPhase,
          refreshQueued, readCount, result, stopTarget
vars == <<day, selection, selectionKind, execution, detailFor, detailPhase,
          refreshQueued, readCount, result, stopTarget>>

Projection == IF day THEN SavedRows ELSE SavedRows \cup LiveRows \cup DiagnosticRows
Readable == SavedRows \cup OffListSaved \cup {UnknownOwner}

Init == /\ day = FALSE
        /\ selection = NoSelection /\ selectionKind = "none"
        /\ execution = NoSelection /\ detailFor = NoSelection /\ detailPhase = "empty"
        /\ refreshQueued = FALSE /\ readCount = 0
        /\ result = "none" /\ stopTarget = NoSelection

Choose(row, kind) ==
    /\ row \in Projection /\ kind \in {"automatic", "explicit"}
    /\ selection' = row /\ selectionKind' = kind
    /\ execution' = IF row \in LiveRows THEN row ELSE NoSelection
    /\ detailFor' = NoSelection /\ detailPhase' = "empty"
    /\ refreshQueued' = FALSE /\ readCount' = 0
    /\ result' = "none" /\ stopTarget' = NoSelection /\ UNCHANGED day

OpenOffList(owner) ==
    /\ owner \in Owners /\ selection' = <<"off-list", owner>>
    /\ selectionKind' = "explicit" /\ execution' = NoSelection
    /\ detailFor' = NoSelection /\ detailPhase' = "empty"
    /\ refreshQueued' = FALSE /\ readCount' = 0
    /\ result' = "none" /\ stopTarget' = NoSelection /\ UNCHANGED day

OpenUnknown ==
    /\ selection' = UnknownOwner /\ selectionKind' = "explicit"
    /\ execution' = NoSelection /\ detailFor' = NoSelection /\ detailPhase' = "empty"
    /\ refreshQueued' = FALSE /\ readCount' = 0
    /\ result' = "none" /\ stopTarget' = NoSelection /\ UNCHANGED day

ResolveOwner(owner) ==
    /\ selection = UnknownOwner /\ owner \in Owners
    /\ selection' = <<"off-list", owner>>
    /\ UNCHANGED <<day, selectionKind, execution, detailFor, detailPhase,
                   refreshQueued, readCount, result, stopTarget>>

ChangeDay(next) ==
    /\ next \in BOOLEAN /\ next # day
    /\ day' = next /\ selection' = NoSelection /\ selectionKind' = "none"
    /\ execution' = NoSelection /\ detailFor' = NoSelection /\ detailPhase' = "empty"
    /\ refreshQueued' = FALSE /\ readCount' = 0
    /\ result' = "none" /\ stopTarget' = NoSelection

StartDetail ==
    /\ selection \in Readable /\ detailPhase = "empty"
    /\ detailFor' = selection /\ detailPhase' = "loading"
    /\ refreshQueued' = FALSE /\ readCount' = 1
    /\ result' = "none" /\ UNCHANGED <<day, selection, selectionKind, execution, stopTarget>>

Notify ==
    /\ detailPhase = "loading"
    /\ refreshQueued' = TRUE
    /\ UNCHANGED <<day, selection, selectionKind, execution, detailFor, detailPhase,
                   readCount, result, stopTarget>>

Reply(value, owner) ==
    /\ detailPhase = "loading" /\ value \in DetailValues /\ owner \in Owners
    /\ IF refreshQueued
       THEN /\ detailPhase' = "loading" /\ readCount' = 2
            /\ UNCHANGED <<selection, result, detailFor>>
       ELSE LET accepted == value # "error" /\ (selection = UnknownOwner \/ selection[2] = owner)
            IN /\ detailPhase' = IF accepted THEN "ready" ELSE "failed"
               /\ result' = IF accepted THEN value ELSE "error"
               /\ readCount' = readCount
               /\ selection' = IF accepted THEN <<selection[1], owner>> ELSE selection
               /\ detailFor' = IF accepted THEN <<selection[1], owner>> ELSE detailFor
    /\ refreshQueued' = FALSE
    /\ UNCHANGED <<day, selectionKind, execution, stopTarget>>
ReplyAny == \E value \in DetailValues, owner \in Owners : Reply(value, owner)

Stop ==
    /\ execution # NoSelection /\ execution = selection
    /\ stopTarget' = execution
    /\ UNCHANGED <<day, selection, selectionKind, execution, detailFor, detailPhase,
                   refreshQueued, readCount, result>>

Next == (\E row \in Projection, kind \in {"automatic", "explicit"} : Choose(row, kind))
        \/ (\E owner \in Owners : OpenOffList(owner)) \/ OpenUnknown
        \/ (\E owner \in Owners : ResolveOwner(owner))
        \/ (\E next \in BOOLEAN : ChangeDay(next))
        \/ StartDetail \/ Notify \/ ReplyAny \/ Stop
Spec == Init /\ [][Next]_vars /\ WF_vars(ReplyAny)

TypeOK == /\ day \in BOOLEAN /\ selectionKind \in {"none", "automatic", "explicit"}
          /\ selection \in {NoSelection} \cup Projection \cup OffListSaved \cup {UnknownOwner}
          /\ execution \in {NoSelection} \cup LiveRows
          /\ detailFor \in {NoSelection} \cup Readable
          /\ detailPhase \in {"empty", "loading", "ready", "failed"}
          /\ refreshQueued \in BOOLEAN /\ readCount \in 0..2
          /\ result \in {"none"} \cup DetailValues
          /\ stopTarget \in {NoSelection} \cup LiveRows
ProjectionBoundary == day => Projection = SavedRows
SessionRowsVisible == ~day => LiveRows \cup DiagnosticRows \subseteq Projection
OwnerQualifiedDetail == detailPhase # "empty" =>
  (detailFor = selection \/ (detailFor = UnknownOwner /\ selection \in OffListSaved))
PublishedOwner == detailPhase = "ready" => detailFor = selection /\ selection[2] \in Owners
KnownOwnerStable == [][ReplyAny /\ selection # UnknownOwner => selection' = selection]_vars
UnknownOwnerExplicit == selection = UnknownOwner => selectionKind = "explicit"
SelectedConsoleOwner == execution = NoSelection \/ execution = selection
StopUsesSelectedOwner == stopTarget = NoSelection \/ stopTarget = selection
AutomaticSelectionVisible == selectionKind = "automatic" => selection \in Projection
SingleQueuedRefresh == ~refreshQueued \/ detailPhase = "loading"
QueuedRefreshDrains == refreshQueued ~> ~refreshQueued
QueuedResponseSuppressed == [][(refreshQueued /\ ReplyAny) =>
  (result' = result /\ readCount' = 2 /\ detailPhase' = "loading")]_vars

=============================================================================
