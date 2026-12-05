--------------------------- MODULE ReleaseDraft ---------------------------
Platforms == {"mac", "linux-x64", "linux-arm64"}
Files(p) == IF p = "mac" THEN {<<p, "dmg">>} ELSE {<<p, "deb">>, <<p, "AppImage">>}
Packages == UNION {Files(p) : p \in Platforms}

VARIABLES draft, jobs, assets, uploaded, appOK, trusted
vars == <<draft, jobs, assets, uploaded, appOK, trusted>>

Init ==
    /\ draft = "absent"
    /\ jobs = [p \in Platforms |-> "building"]
    /\ assets = {}
    /\ uploaded = {}
    /\ appOK = FALSE
    /\ trusted = FALSE

\* One API call creates the draft at this run's SHA. All jobs receive its ID.
Create ==
    /\ draft = "absent"
    /\ draft' = "open"
    /\ UNCHANGED <<jobs, assets, uploaded, appOK, trusted>>

Build(p) ==
    /\ jobs[p] = "building"
    /\ jobs' = [jobs EXCEPT ![p] = "uploading"]
    /\ IF p = "mac" THEN appOK' \in BOOLEAN ELSE UNCHANGED appOK
    /\ UNCHANGED <<draft, assets, uploaded, trusted>>

RemoveExisting(p, file) ==
    /\ jobs[p] = "uploading"
    /\ file \in (Files(p) \cap assets) \ uploaded
    /\ assets' = assets \ {file}
    /\ trusted' = IF p = "mac" THEN FALSE ELSE trusted
    /\ UNCHANGED <<draft, jobs, uploaded, appOK>>

Upload(p, file) ==
    /\ jobs[p] = "uploading"
    /\ file \in Files(p) \ assets
    /\ assets' = assets \cup {file}
    /\ uploaded' = uploaded \cup {file}
    /\ trusted' = IF p = "mac" THEN appOK ELSE trusted
    /\ UNCHANGED <<draft, jobs, appOK>>

Finish(p) ==
    /\ jobs[p] = "uploading"
    /\ Files(p) \subseteq uploaded
    /\ p = "mac" => appOK
    /\ jobs' = [jobs EXCEPT ![p] = "passed"]
    /\ UNCHANGED <<draft, assets, uploaded, appOK, trusted>>

FailOrRetry(p) ==
    /\ jobs[p] \in {"building", "uploading", "failed"}
    /\ jobs' = [jobs EXCEPT ![p] = IF @ = "failed" THEN "building" ELSE "failed"]
    /\ uploaded' = uploaded \ Files(p)
    /\ UNCHANGED <<draft, assets, appOK, trusted>>

Publish ==
    /\ \A p \in Platforms : jobs[p] = "passed"
    /\ draft' = "public"
    /\ UNCHANGED <<jobs, assets, uploaded, appOK, trusted>>

Next ==
    \/ Create
    \/ /\ draft = "open"
       /\ \/ \E p \in Platforms :
                \/ Build(p) \/ Finish(p) \/ FailOrRetry(p)
                \/ \E f \in Files(p) : RemoveExisting(p, f) \/ Upload(p, f)
          \/ Publish
    \/ /\ draft = "public"
       /\ UNCHANGED vars

Spec == Init /\ [][Next]_vars

PublicIsComplete == draft = "public" => assets = Packages /\ trusted
PassedHasAssets == \A p \in Platforms : jobs[p] = "passed" => Files(p) \subseteq assets
=============================================================================
