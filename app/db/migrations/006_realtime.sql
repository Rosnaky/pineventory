-- Row versions and change notifications.
-- Every committed change to items, checkouts or the audit log is announced on
-- the 'pineventory_changes' channel, no matter which process made it.

ALTER TABLE items ADD COLUMN version BIGINT NOT NULL DEFAULT 1;
ALTER TABLE checkouts ADD COLUMN version BIGINT NOT NULL DEFAULT 1;

CREATE FUNCTION bump_item_version() RETURNS trigger AS $$
BEGIN
    NEW.version := OLD.version + 1;
    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION bump_checkout_version() RETURNS trigger AS $$
BEGIN
    NEW.version := OLD.version + 1;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Payloads are capped at 8000 bytes, so send identifiers and let listeners load the row.
CREATE FUNCTION notify_change() RETURNS trigger AS $$
DECLARE
    rec RECORD;
    row_version BIGINT := 0;
BEGIN
    IF TG_OP = 'DELETE' THEN
        rec := OLD;
    ELSE
        rec := NEW;
    END IF;

    IF TG_TABLE_NAME <> 'audit_log' THEN
        row_version := rec.version;
    END IF;

    PERFORM pg_notify('pineventory_changes', json_build_object(
        'table', TG_TABLE_NAME,
        'op', lower(TG_OP),
        'id', rec.id,
        'guild_id', rec.guild_id,
        'version', row_version
    )::text);
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER items_version BEFORE UPDATE ON items
    FOR EACH ROW EXECUTE FUNCTION bump_item_version();
CREATE TRIGGER checkouts_version BEFORE UPDATE ON checkouts
    FOR EACH ROW EXECUTE FUNCTION bump_checkout_version();

CREATE TRIGGER items_notify AFTER INSERT OR UPDATE OR DELETE ON items
    FOR EACH ROW EXECUTE FUNCTION notify_change();
CREATE TRIGGER checkouts_notify AFTER INSERT OR UPDATE OR DELETE ON checkouts
    FOR EACH ROW EXECUTE FUNCTION notify_change();
CREATE TRIGGER audit_log_notify AFTER INSERT ON audit_log
    FOR EACH ROW EXECUTE FUNCTION notify_change();
