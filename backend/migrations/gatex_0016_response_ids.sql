-- GateX: what the gateway answered each call with (调用明细的「响应 ID」和状态码).
--
-- Written by the request log's gateway tap while gatex.request_log is on
-- (backend/internal/gatex/reqlog/response_store.go), read by the GateX call
-- lists with a LEFT JOIN on usage_logs.request_id. request_id has the
-- usage_logs form ("client:" + the client request id); response_id is the id
-- the answer written to the client carried (chatcmpl-…, msg_…, resp_…), NULL
-- when it carried none; status_code is the HTTP status written to the client,
-- NULL when none was (nothing written before the chain returned).
-- Rows older than the oldest usage_logs row are pruned by the writer.
-- Immutable once released. Creates only a table of our own.

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS gatex_response_ids (
  request_id  TEXT        PRIMARY KEY,
  api_key_id  BIGINT      NOT NULL,
  response_id TEXT,
  status_code INTEGER,
  created_at  TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_gatex_response_ids_created_at ON gatex_response_ids (created_at);

-- The lists filter on a case-insensitive part of the response id (ILIKE
-- '%…%'): a trigram index serves it. pg_trgm is optional, as in upstream's
-- 033 and 065: without it the filter still works, by scanning this table.
DO $$
BEGIN
  BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pg_trgm extension not created: %', SQLERRM;
  END;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_gatex_response_ids_response_id_trgm
             ON gatex_response_ids USING gin (response_id gin_trgm_ops)';
  ELSE
    RAISE NOTICE 'skip the response id trigram index because pg_trgm is unavailable';
  END IF;
END $$;
