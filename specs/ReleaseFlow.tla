---------------------------- MODULE ReleaseFlow ----------------------------
\* Explicit state model for .github/workflows/release.yml:
\* - create-draft: rejects already-published tags and creates one draft bound
\*   to the dispatched commit SHA before any build job starts.
\* - build-macos / build-linux: upload in parallel to that exact releaseId,
\*   supporting job failures and "Re-run failed jobs".
\* - macOS API key lifecycle: validates secrets before writing a fixed-path
\*   .p8 file, and always() removes it on success, failure, or cancellation.
EXTENDS FiniteSets, Naturals

CONSTANTS Jobs, Shas, DraftIds

VARIABLES published, runSha, draftState, draftId, draftSha,
          jobState, jobTarget,
          secretsPresent, keyStep, keyFile, keyEnv

vars == <<published, runSha, draftState, draftId, draftSha,
          jobState, jobTarget,
          secretsPresent, keyStep, keyFile, keyEnv>>

Init ==
  /\ published \in BOOLEAN
  /\ runSha \in Shas
  /\ draftState = "pending"
  /\ draftId = 0
  /\ draftSha = "none"
  /\ jobState = [j \in Jobs |-> "idle"]
  /\ jobTarget = [j \in Jobs |-> 0]
  /\ secretsPresent \in BOOLEAN
  /\ keyStep = "init"
  /\ keyFile = "absent"
  /\ keyEnv = FALSE

\* --- create-draft job ---

RejectPublishedTag ==
  /\ draftState = "pending"
  /\ published
  /\ draftState' = "rejected"
  /\ UNCHANGED <<published, runSha, draftId, draftSha,
                 jobState, jobTarget,
                 secretsPresent, keyStep, keyFile, keyEnv>>

CreateDraft(d) ==
  /\ draftState = "pending"
  /\ ~published
  /\ d \in DraftIds
  /\ draftState' = "created"
  /\ draftId' = d
  /\ draftSha' = runSha
  /\ UNCHANGED <<published, runSha, jobState, jobTarget,
                 secretsPresent, keyStep, keyFile, keyEnv>>

\* --- build-macos / build-linux jobs (needs: create-draft) ---

UploadToDraft(j) ==
  /\ draftState = "created"
  /\ jobState[j] = "idle"
  /\ (j = "macos" => keyStep = "building")
  /\ jobState' = [jobState EXCEPT ![j] = "uploaded"]
  /\ jobTarget' = [jobTarget EXCEPT ![j] = draftId]
  /\ UNCHANGED <<published, runSha, draftState, draftId, draftSha,
                 secretsPresent, keyStep, keyFile, keyEnv>>

FailJob(j) ==
  /\ draftState = "created"
  /\ jobState[j] = "idle"
  /\ jobState' = [jobState EXCEPT ![j] = "failed"]
  /\ UNCHANGED <<published, runSha, draftState, draftId, draftSha,
                 jobTarget, secretsPresent, keyStep, keyFile, keyEnv>>

RerunFailedJob(j) ==
  /\ draftState = "created"
  /\ jobState[j] = "failed"
  /\ jobState' = [jobState EXCEPT ![j] = "idle"]
  /\ UNCHANGED <<published, runSha, draftState, draftId, draftSha,
                 jobTarget, secretsPresent, keyStep, keyFile, keyEnv>>

\* --- build-macos .p8 API key lifecycle ---

FailMissingSecrets ==
  /\ draftState = "created"
  /\ keyStep = "init"
  /\ ~secretsPresent
  /\ keyStep' = "cleaning"
  /\ UNCHANGED <<published, runSha, draftState, draftId, draftSha,
                 jobState, jobTarget, secretsPresent, keyFile, keyEnv>>

WriteApiKey ==
  /\ draftState = "created"
  /\ keyStep = "init"
  /\ secretsPresent
  /\ keyEnv' = TRUE
  /\ keyFile' = "present"
  /\ keyStep' = "building"
  /\ UNCHANGED <<published, runSha, draftState, draftId, draftSha,
                 jobState, jobTarget, secretsPresent>>

EnterCleanup ==
  /\ keyStep = "building"
  /\ keyStep' = "cleaning"
  /\ UNCHANGED <<published, runSha, draftState, draftId, draftSha,
                 jobState, jobTarget, secretsPresent, keyFile, keyEnv>>

FinishCleanup ==
  /\ keyStep = "cleaning"
  /\ keyFile' = "absent"
  /\ keyStep' = "done"
  /\ UNCHANGED <<published, runSha, draftState, draftId, draftSha,
                 jobState, jobTarget, secretsPresent, keyEnv>>

Quiescent ==
  /\ \/ draftState = "rejected"
     \/ (draftState = "created" /\ keyStep = "done" /\
         \A j \in Jobs : jobState[j] \in {"uploaded", "failed"})
  /\ UNCHANGED vars

Next ==
  \/ RejectPublishedTag
  \/ \E d \in DraftIds : CreateDraft(d)
  \/ \E j \in Jobs : UploadToDraft(j) \/ FailJob(j) \/ RerunFailedJob(j)
  \/ FailMissingSecrets
  \/ WriteApiKey
  \/ EnterCleanup
  \/ FinishCleanup
  \/ Quiescent

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(FinishCleanup)

\* --- Safety invariants ---

NoDraftForPublishedTag ==
  published => draftState # "created"

SingleDraftBoundToRunSha ==
  draftState = "created" => (draftId \in DraftIds /\ draftSha = runSha)

AllUploadsTargetRunDraft ==
  \A j \in Jobs :
    jobState[j] = "uploaded" => (draftState = "created" /\ jobTarget[j] = draftId)

MacUploadRequiresSecrets ==
  jobState["macos"] = "uploaded" => (secretsPresent /\ keyEnv)

NoKeyWithoutSecrets ==
  ~secretsPresent => keyFile = "absent"

NoLeakedKeyAtDone ==
  keyStep = "done" => keyFile = "absent"

\* --- Liveness property ---

CleanupAlwaysRemovesKey ==
  (keyStep = "cleaning") ~> (keyStep = "done" /\ keyFile = "absent")
=============================================================================
