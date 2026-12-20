-- Preserve the exact CREATE statements from 0726a9f for sqlite_schema comparison.
CREATE TABLE workspace(id TEXT NOT NULL PRIMARY KEY,canonical_path BLOB NOT NULL UNIQUE,repo_url TEXT,root_relpath TEXT);
CREATE INDEX workspace_repo_url ON workspace(repo_url);
CREATE TABLE invocation(id TEXT NOT NULL PRIMARY KEY,workspace_id TEXT REFERENCES workspace(id),
                    cmd TEXT,target_pattern TEXT,started_at_ms INTEGER,finished_at_ms INTEGER,exit_code INTEGER,
                    spawn_cache_hits INTEGER,spawn_total INTEGER,analysis_ms INTEGER,execution_ms INTEGER,
                    attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt>=0),
                    received_complete INTEGER NOT NULL DEFAULT 0 CHECK(received_complete IN (0,1)));
CREATE INDEX invocation_workspace_started ON invocation(workspace_id,started_at_ms DESC,id);
