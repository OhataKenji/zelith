---------------------------- MODULE ReleaseFlow ----------------------------
\* Explicit state model for the macOS App Store Connect .p8 key lifecycle in
\* .github/workflows/release.yml (`publish-tauri` on macos-latest):
\* - Exports APPLE_API_KEY_PATH via GITHUB_ENV before writing the key to the
\*   fixed path $RUNNER_TEMP/apple-api-key.p8 with umask 077.
\* - Runs tauri-action (which fails on empty APPLE_* env vars via
\*   tauri-bundler's var_os checks) and deletes the key in an `if: always()`
\*   step on success, failure, or cancellation.

VARIABLES step, keyEnv, keyFile
vars == <<step, keyEnv, keyFile>>

Init ==
  /\ step = "init"
  /\ keyEnv = FALSE
  /\ keyFile = "absent"

ExportKeyEnv ==
  /\ step = "init"
  /\ keyEnv' = TRUE
  /\ step' = "env_set"
  /\ UNCHANGED keyFile

WriteKeyFile ==
  /\ step = "env_set"
  /\ keyFile' = "present"
  /\ step' = "building"
  /\ UNCHANGED keyEnv

FinishOrAbort ==
  /\ step \in {"env_set", "building"}
  /\ step' = "cleaning"
  /\ UNCHANGED <<keyEnv, keyFile>>

FinishCleanup ==
  /\ step = "cleaning"
  /\ keyFile' = "absent"
  /\ step' = "done"
  /\ UNCHANGED keyEnv

Quiescent ==
  /\ step = "done"
  /\ UNCHANGED vars

Next ==
  \/ ExportKeyEnv
  \/ WriteKeyFile
  \/ FinishOrAbort
  \/ FinishCleanup
  \/ Quiescent

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(FinishCleanup)

\* --- Safety invariants ---

KeyFileRequiresEnv ==
  keyFile = "present" => keyEnv

NoLeakedKeyAtDone ==
  step = "done" => keyFile = "absent"

\* --- Liveness property ---

CleanupAlwaysRemovesKey ==
  (step = "cleaning") ~> (step = "done" /\ keyFile = "absent")
=============================================================================
