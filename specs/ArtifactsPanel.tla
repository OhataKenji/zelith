---- MODULE ArtifactsPanel ----
\* Two target rows in one mounted panel. Only the first has a configuration.
VARIABLE open
Rows == {1, 2}
Init == open = {}
Toggle(i) == open' = IF i \in open THEN open \ {i} ELSE open \cup {i}
Spec == Init /\ [][\E i \in Rows : Toggle(i)]_open

Configurations == {i \in Rows : i \in open /\ i = 1}
StartsCollapsed == open = {} /\ Configurations = {}
ConfigurationFollowsRow ==
    [][(Toggle(1) => Configurations' = {1} \ Configurations) /\
       (Toggle(2) => UNCHANGED Configurations)]_open
====
