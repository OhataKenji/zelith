----------------------------- MODULE DocDisclosure ----------------------------
\* Rule and attribute DocString instances are keyed mounts. A text change is a
\* remount, so disclosure starts closed; empty and short docs have no toggle.
Keys == {"first","second"}
Texts == {"empty","short","long"}
VARIABLES key, ruleText, attrText, ruleOpen, attrOpen
vars == <<key,ruleText,attrText,ruleOpen,attrOpen>>
Init == key = "first" /\ ruleText = "long" /\ attrText = "long"
        /\ ruleOpen = FALSE /\ attrOpen = FALSE
Remount(k,r,a) == /\ k # key
                  /\ key' = k /\ ruleText' = r /\ attrText' = a
                  /\ ruleOpen' = FALSE /\ attrOpen' = FALSE
ToggleRule == /\ ruleText = "long"
              /\ ruleOpen' = ~ruleOpen
              /\ UNCHANGED <<key,ruleText,attrText,attrOpen>>
ToggleAttribute == /\ attrText = "long"
                   /\ attrOpen' = ~attrOpen
                   /\ UNCHANGED <<key,ruleText,attrText,ruleOpen>>
Next == ToggleRule \/ ToggleAttribute
        \/ (\E k \in Keys, r \in Texts, a \in Texts : Remount(k,r,a))
Spec == Init /\ [][Next]_vars
ClosedUnlessLong == (ruleText = "long" \/ ~ruleOpen) /\ (attrText = "long" \/ ~attrOpen)
KeyedRemountCloses == [][(\E k \in Keys, r \in Texts, a \in Texts : Remount(k,r,a)) =>
                           ~ruleOpen' /\ ~attrOpen']_vars
RuleToggleIndependent == [][ToggleRule => attrOpen' = attrOpen /\ attrText' = attrText]_vars
AttributeToggleIndependent == [][ToggleAttribute => ruleOpen' = ruleOpen /\ ruleText' = ruleText]_vars
=============================================================================
