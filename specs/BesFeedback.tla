----------------------------- MODULE BesFeedback ----------------------------
\* Startup can bind the preferred port, fall back, or fail entirely.
VARIABLES port, problem, setup
vars == <<port, problem, setup>>
Init == /\ port \in {"default", "temporary", "none"}
        /\ problem = (port # "default")
        /\ setup \in BOOLEAN
Navigate == /\ setup' = ~setup /\ UNCHANGED <<port, problem>>
Spec == Init /\ [][Navigate]_vars
GlobalError == problem /\ port = "none"
SessionOption == setup /\ port \notin {"none", "default"}
Actionable == /\ (GlobalError => ~SessionOption)
              /\ (setup /\ problem => GlobalError \/ SessionOption)
              /\ (port = "temporary" => ~GlobalError)
=============================================================================
