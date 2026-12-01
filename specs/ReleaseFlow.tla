---------------------------- MODULE ReleaseFlow ----------------------------
\* Explicit state model for the macOS App Store Connect .p8 key lifecycle in
\* .github/workflows/release.yml (`publish-tauri` on macos-latest):
\* - Validates all 6 APPLE_* secrets fail-fast before writing the key.
\* - Writes the key to the fixed path $RUNNER_TEMP/apple-api-key.p8 with
\*   umask 077 and exports APPLE_API_KEY_PATH via GITHUB_ENV.
\* - Deletes the key file in an `if: always()` step on success, failure, or
\*   cancellation.
\* Draft release creation and asset upload are delegated to
\* `tauri-apps/tauri-action` (single-job example workflow shape).

VARIABLES secretsPresent, step, keyEnv, keyFile, built
vars == <<secretsPresent, step, keyEnv, keyFile, built>>

Init ==
  /\ secretsPresent \in BOOLEAN
  /\ step = "init"
  /\ keyEnv = FALSE
  /\ keyFile = "absent"
  /\ built = FALSE

FailMissingSecrets ==
  /\ step = "init"
  /\ ~secretsPresent
  /\ step' = "cleaning"
  /\ UNCHANGED <<secretsPresent, keyEnv, keyFile, built>>

ExportKeyEnv ==
  /\ step = "init"
  /\ secretsPresent
  /\ keyEnv' = TRUE
  /\ step' = "env_set"
  /\ UNCHANGED <<secretsPresent, keyFile, built>>

WriteKeyFile ==
  /\ step = "env_set"
  /\ keyFile' = "present"
  /\ step' = "building"
  /\ UNCHANGED <<secretsPresent, keyEnv, built>>

CompleteBuild ==
  /\ step = "building"
  /\ built' = TRUE
  /\ step' = "cleaning"
  /\ UNCHANGED <<secretsPresent, keyEnv, keyFile>>

FailOrCancel ==
  /\ step \in {"env_set", "building"}
  /\ step' = "cleaning"
  /\ UNCHANGED <<secretsPresent, keyEnv, keyFile, built>>

FinishCleanup ==
  /\ step = "cleaning"
  /\ keyFile' = "absent"
  /\ step' = "done"
  /\ UNCHANGED <<secretsPresent, keyEnv, built>>

Quiescent ==
  /\ step = "done"
  /\ UNCHANGED vars

Next ==
  \/ FailMissingSecrets
  \/ ExportKeyEnv
  \/ WriteKeyFile
  \/ CompleteBuild
  \/ FailOrCancel
  \/ FinishCleanup
  \/ Quiescent

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(FinishCleanup)

\* --- Safety invariants ---

BuildRequiresSecretsAndKey ==
  built => (secretsPresent /\ keyEnv)

NoKeyWithoutSecrets ==
  ~secretsPresent => keyFile = "absent"

KeyFileRequiresEnv ==
  keyFile = "present" => keyEnv

NoLeakedKeyAtDone ==
  step = "done" => keyFile = "absent"

\* --- Liveness property ---

CleanupAlwaysRemovesKey ==
  (step = "cleaning") ~> (step = "done" /\ keyFile = "absent")
=============================================================================
