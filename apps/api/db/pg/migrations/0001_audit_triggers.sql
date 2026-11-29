-- Custom SQL migration (drizzle-kit generate --custom): audit_event is append-only.
-- Any DELETE or TRUNCATE, and any UPDATE except filling a row's null prev_hash and hash once with
-- every other column unchanged, raises P0001 'audit_event is append-only', which aborts the
-- statement and with it the caller's transaction. The SQLite twin is migrations 0002 and 0006.
CREATE FUNCTION audit_event_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
	-- Nested, not AND-ed: OLD and NEW don't exist for TRUNCATE, and SQL doesn't promise to
	-- short-circuit.
	IF TG_OP = 'UPDATE' THEN
		IF OLD.hash IS NULL AND OLD.prev_hash IS NULL AND NEW.hash IS NOT NULL
			AND NEW.id IS NOT DISTINCT FROM OLD.id
			AND NEW.at IS NOT DISTINCT FROM OLD.at
			AND NEW.actor_user_id IS NOT DISTINCT FROM OLD.actor_user_id
			AND NEW.assessment_id IS NOT DISTINCT FROM OLD.assessment_id
			AND NEW.action IS NOT DISTINCT FROM OLD.action
			AND NEW.entity_type IS NOT DISTINCT FROM OLD.entity_type
			AND NEW.entity_id IS NOT DISTINCT FROM OLD.entity_id
			AND NEW."before" IS NOT DISTINCT FROM OLD."before"
			AND NEW."after" IS NOT DISTINCT FROM OLD."after"
			AND NEW.request_id IS NOT DISTINCT FROM OLD.request_id
		THEN
			RETURN NEW;
		END IF;
	END IF;
	RAISE EXCEPTION 'audit_event is append-only' USING ERRCODE = 'P0001';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_event_no_update BEFORE UPDATE ON audit_event
	FOR EACH ROW EXECUTE FUNCTION audit_event_guard();
--> statement-breakpoint
CREATE TRIGGER audit_event_no_delete BEFORE DELETE ON audit_event
	FOR EACH ROW EXECUTE FUNCTION audit_event_guard();
--> statement-breakpoint
CREATE TRIGGER audit_event_no_truncate BEFORE TRUNCATE ON audit_event
	FOR EACH STATEMENT EXECUTE FUNCTION audit_event_guard();
