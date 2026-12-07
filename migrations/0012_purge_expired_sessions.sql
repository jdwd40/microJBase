-- Migration 0012: bounded purge of dead sessions and application credentials.
--
-- Every login inserts a session row and the runtime role has no DELETE
-- grant, so expired and revoked sessions (and expired application tokens and
-- codes) otherwise accumulate forever. This owner-run function deletes at
-- most p_limit rows of each kind per call; the server calls it at startup
-- and periodically. Nothing it deletes can authenticate any more: every
-- credential check already requires revoked_at IS NULL and an unexpired row.
--
-- The runtime role needs an explicit, out-of-band grant (migrations grant
-- nothing; see docs/deployment.md):
--   GRANT EXECUTE ON FUNCTION microjbase.purge_expired_sessions(integer)
--     TO microjbase_runtime;

CREATE FUNCTION microjbase.purge_expired_sessions(p_limit integer DEFAULT 1000)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  bound integer := least(greatest(coalesce(p_limit, 1000), 1), 10000);
  removed integer;
BEGIN
  DELETE FROM microjbase.application_codes c
   WHERE c.ctid IN (
     SELECT ctid FROM microjbase.application_codes
      WHERE expires_at <= statement_timestamp()
      LIMIT bound FOR UPDATE SKIP LOCKED);

  DELETE FROM microjbase.application_tokens t
   WHERE t.ctid IN (
     SELECT ctid FROM microjbase.application_tokens
      WHERE expires_at <= statement_timestamp()
      LIMIT bound FOR UPDATE SKIP LOCKED);

  DELETE FROM microjbase.sessions s
   WHERE s.id IN (
     SELECT id FROM microjbase.sessions
      WHERE expires_at <= statement_timestamp() OR revoked_at IS NOT NULL
      LIMIT bound FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END
$$;

REVOKE ALL ON FUNCTION microjbase.purge_expired_sessions(integer) FROM PUBLIC;

CREATE INDEX IF NOT EXISTS idx_sessions_expires_at
  ON microjbase.sessions(expires_at);
