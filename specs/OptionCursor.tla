----------------------------- MODULE OptionCursor -----------------------------
EXTENDS Integers
\* One palette or search input, using moveIndex. Count changes model new
\* rankings. "available" abstracts the presence of a search index. In the
\* palette a closed dialog has no rendered items. Pointer input below is a
\* changed coordinate; stationary, repeated and composing inputs can stutter.
VARIABLES widget, opened, available, count, cursor, picked
vars == <<widget,opened,available,count,cursor,picked>>
Init == widget \in {"palette","search"} /\ opened = FALSE /\ available = TRUE /\ count = 0 /\ cursor = 0 /\ picked = -1
Expanded == opened /\ (widget = "palette" \/ available)
Active == IF count = 0 THEN 0 ELSE IF cursor < count THEN cursor ELSE count - 1
Displayed == IF Expanded /\ count > 0 THEN Active ELSE -1
Results(n,a) == count' = n /\ available' = a /\ UNCHANGED <<widget,opened,cursor,picked>>
OpenPalette == widget = "palette" /\ ~opened /\ opened' = TRUE /\ cursor' = 0 /\ UNCHANGED <<widget,available,count,picked>>
Type(nonblank) == (widget = "search" \/ opened) /\ cursor' = 0
                  /\ opened' = (widget = "palette" \/ nonblank)
                  /\ UNCHANGED <<widget,available,count,picked>>
Move(d) == (Expanded \/ (widget = "search" /\ available)) /\ count > 0 /\ opened' = TRUE
           /\ cursor' = (IF ~Expanded THEN 0 ELSE
                IF Active + d < 0 THEN 0 ELSE IF Active + d >= count THEN count - 1 ELSE Active + d)
           /\ UNCHANGED <<widget,available,count,picked>>
Point(i) == widget = "palette" /\ Expanded /\ i < count /\ cursor' = i
            /\ UNCHANGED <<widget,opened,available,count,picked>>
Choose(i) == Expanded /\ i < count /\ picked' = i /\ opened' = FALSE
             /\ cursor' = (IF widget = "search" THEN 0 ELSE cursor)
             /\ UNCHANGED <<widget,available,count>>
Enter == Displayed >= 0 /\ Choose(Active)
Close == opened' = FALSE /\ UNCHANGED <<widget,available,count,cursor,picked>>
Next == OpenPalette \/ Close \/ (\E n \in 0..3,a \in BOOLEAN : Results(n,a))
        \/ (\E b \in BOOLEAN : Type(b)) \/ Move(1) \/ Move(-1)
        \/ (\E i \in 0..2 : Point(i) \/ Choose(i)) \/ Enter
Spec == Init /\ [][Next]_vars
CursorInList == Displayed = -1 \/ Displayed \in 0..(count-1)
PickOnlyAnOption == [][picked' # picked => Expanded /\ picked' \in 0..(count-1) /\ opened' = FALSE]_vars
EnterPicksHighlight == [][Enter => picked' = Displayed]_vars
ShrinkPreservesInput == [][count' # count => UNCHANGED <<cursor,picked>>]_vars
=============================================================================
