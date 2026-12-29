-- Apply with psql -1. Block inserts until historical events and the live trigger agree.
LOCK TABLE hf.audit IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE hf.event_namespace (
    singleton boolean PRIMARY KEY CHECK (singleton),
    namespace uuid NOT NULL DEFAULT gen_random_uuid()
);
INSERT INTO hf.event_namespace(singleton) VALUES (true);
CREATE TABLE hf.events (
    tenant uuid NOT NULL,
    seq bigint GENERATED ALWAYS AS IDENTITY,
    event_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
    audit_event bigint NOT NULL UNIQUE REFERENCES hf.audit(event),
    at timestamptz NOT NULL,
    request_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    action text NOT NULL,
    property_id bigint,
    object_id bigint,
    version bigint,
    changed boolean NOT NULL,
    PRIMARY KEY (tenant, seq)
);
CREATE INDEX events_for_property ON hf.events (tenant, property_id, seq DESC);
CREATE INDEX events_for_request ON hf.events (tenant, request_id);

-- Bind the actual login role to one stream. SET ROLE and client settings cannot change it.
CREATE TABLE hf.publishers (
    tenant uuid PRIMARY KEY,
    login_role name NOT NULL UNIQUE,
    topic text NOT NULL UNIQUE CHECK (
        topic ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$'
    )
);
CREATE TABLE hf.event_offsets (
    tenant uuid PRIMARY KEY,
    acknowledged bigint NOT NULL CHECK (acknowledged > 0),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

REVOKE ALL ON hf.event_namespace, hf.events, hf.publishers, hf.event_offsets
    FROM PUBLIC, housefile_api, annixe_publisher;
GRANT USAGE ON SCHEMA hf TO annixe_publisher;
ALTER TABLE hf.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE hf.events FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
    EXECUTE format('CREATE POLICY maintain_events ON hf.events TO %I
                    USING (true) WITH CHECK (true)',current_user);
END $$;
CREATE POLICY owner_events ON hf.events FOR SELECT TO housefile_api
    USING (tenant=hf.tenant() AND hf.role()='owner');
GRANT SELECT ON hf.events TO housefile_api;

CREATE FUNCTION hf.append_event(source hf.audit) RETURNS void LANGUAGE plpgsql
    SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    actor_key uuid;
    label text;
BEGIN
    -- Allocate the identity after the lock, so a tenant's lower numbers always commit first.
    -- Updating a shared counter row would abort concurrent REPEATABLE READ requests.
    PERFORM pg_advisory_xact_lock(hashtextextended('annixe.append.'||source.tenant::text,0));
    SELECT left(encode(sha256(convert_to(json_build_array(namespace,source.tenant,source.actor)::text,
           'UTF8')),'hex'),32)::uuid INTO STRICT actor_key FROM hf.event_namespace;

    -- New action names stay private until explicitly approved for publication.
    label := CASE WHEN source.action IN (
        'Opened portfolio','Created property','Compared property','Replaced rent roll',
        'Updated building plan','Viewed building plan','Imported document','Downloaded original',
        'Read document','Removed document','Reviewed document','Searched documents',
        'Rejected local draft','Requested local draft','Returned local draft','Previewed email',
        'Opened follow-up','Closed follow-up','Reopened follow-up','Saved comparison',
        'Exported review record','Exported rent roll','Exported unit report',
        'Opened workflows','Saved workflow','Removed workflow','Reviewed uncertain workflow delivery',
        'Previewed workflow','Started workflow delivery','Ran workflow','Recorded workflow delivery result',
        'Tested workflow','Workflow test passed','Workflow test failed',
        'Viewed cash forecast','Removed forecast plan','Saved forecast plan',
        'Previewed forecast plan','Exported forecast CSV','Viewed finances','Added rent charge',
        'Recorded operating expense','Recorded rent payment','Voided ledger entry','Set property value',
        'Edited renovation scenario','Added renovation scenario','Removed renovation scenario',
        'Viewed service contracts','Saved supplier','Saved service contract','Logged service visit',
        'Removed supplier','Removed service contract','Viewed tenancies','Removed tenancy',
        'Updated tenancy','Added tenancy','Viewed maintenance','Opened repair','Assigned repair',
        'Recorded repair quote','Approved repair quote','Replied to resident','Added repair note',
        'Completed repair','Reopened repair','Issued resident access','Revoked resident access',
        'Shared file with resident','Resident downloaded file','Resident viewed portal',
        'Resident reported repair','Resident replied to repair','Viewed journal',
        'Mapped journal accounts','Previewed journal import','Imported journal','Exported journal',
        'Posted journal entry','Reversed journal entry','Closed accounting period',
        'Booked supplier invoice','Viewed audit events','Exported audit events'
    ) THEN source.action WHEN source.changed THEN 'Changed record' ELSE 'Accessed record' END;

    INSERT INTO hf.events(tenant,audit_event,at,request_id,actor_id,action,
                          property_id,object_id,version,changed)
    VALUES (source.tenant,source.event,source.at,source.request_id,actor_key,label,
            source.property_id,source.object_id,source.version,source.changed);
END $$;
REVOKE ALL ON FUNCTION hf.append_event(hf.audit) FROM PUBLIC;

DO $$
DECLARE item hf.audit;
BEGIN
    FOR item IN SELECT * FROM hf.audit ORDER BY tenant,event LOOP
        PERFORM hf.append_event(item);
    END LOOP;
END $$;

CREATE FUNCTION hf.emit_event() RETURNS trigger LANGUAGE plpgsql
    SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    PERFORM hf.append_event(NEW);
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION hf.emit_event() FROM PUBLIC;
CREATE TRIGGER emit_event AFTER INSERT ON hf.audit
    FOR EACH ROW EXECUTE FUNCTION hf.emit_event();

CREATE FUNCTION hf.immutable_history() RETURNS trigger LANGUAGE plpgsql
    SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'Audit history is append-only' USING ERRCODE='42501';
END $$;
REVOKE ALL ON FUNCTION hf.immutable_history() FROM PUBLIC;
CREATE TRIGGER protect_audit BEFORE UPDATE OR DELETE OR TRUNCATE ON hf.audit
    FOR EACH STATEMENT EXECUTE FUNCTION hf.immutable_history();
CREATE TRIGGER protect_events BEFORE UPDATE OR DELETE OR TRUNCATE ON hf.events
    FOR EACH STATEMENT EXECUTE FUNCTION hf.immutable_history();

-- Use a separate lock for publishers. A broker stall must never delay business writes.
CREATE FUNCTION hf.publisher_scope() RETURNS hf.publishers LANGUAGE plpgsql
    SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE scope hf.publishers;
BEGIN
    SELECT * INTO scope FROM hf.publishers WHERE login_role=session_user FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Publisher is not assigned' USING ERRCODE='42501';
    END IF;
    IF NOT pg_try_advisory_xact_lock(hashtextextended('annixe.publisher.'||scope.tenant::text,0)) THEN
        RAISE EXCEPTION 'Another publisher holds this stream' USING ERRCODE='55P03';
    END IF;
    RETURN scope;
END $$;
REVOKE ALL ON FUNCTION hf.publisher_scope() FROM PUBLIC;

CREATE FUNCTION hf.publisher_next(replay_seq bigint DEFAULT NULL)
    RETURNS TABLE(topic text, envelope jsonb) LANGUAGE plpgsql
    SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    scope hf.publishers := hf.publisher_scope();
    checkpoint bigint;
BEGIN
    checkpoint := coalesce((SELECT acknowledged FROM hf.event_offsets WHERE tenant=scope.tenant),0);
    IF replay_seq IS NOT NULL AND replay_seq<1 THEN
        RAISE EXCEPTION 'Replay requires an acknowledged event' USING ERRCODE='22023';
    END IF;
    RETURN QUERY SELECT scope.topic,jsonb_build_object(
        'schema','annixe.audit.v1','tenant',e.tenant,'seq',e.seq,
        'event_id',e.event_id,'at',to_char(e.at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'request_id',e.request_id,'actor_id',e.actor_id,'action',e.action,
        'property_id',e.property_id,'object_id',e.object_id,'version',e.version,'changed',e.changed
    ) FROM hf.events e
      WHERE e.tenant=scope.tenant AND e.seq>=coalesce(replay_seq,checkpoint+1)
      AND (replay_seq IS NULL OR e.seq<=checkpoint)
      ORDER BY e.seq LIMIT 1;
END $$;

CREATE FUNCTION hf.publisher_ack(delivered uuid) RETURNS void LANGUAGE plpgsql
    SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    scope hf.publishers := hf.publisher_scope();
    expected bigint;
BEGIN
    SELECT e.seq INTO expected FROM hf.events e WHERE e.tenant=scope.tenant AND e.seq>
        coalesce((SELECT acknowledged FROM hf.event_offsets WHERE tenant=scope.tenant),0)
        ORDER BY e.seq LIMIT 1;
    IF NOT EXISTS(SELECT FROM hf.events WHERE tenant=scope.tenant AND seq=expected AND event_id=delivered) THEN
        RAISE EXCEPTION 'Invalid event acknowledgement' USING ERRCODE='22023';
    END IF;
    INSERT INTO hf.event_offsets (tenant,acknowledged) VALUES (scope.tenant,expected)
        ON CONFLICT (tenant) DO UPDATE SET acknowledged=excluded.acknowledged,updated_at=clock_timestamp();
END $$;
REVOKE ALL ON FUNCTION hf.publisher_next(bigint), hf.publisher_ack(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hf.publisher_next(bigint), hf.publisher_ack(uuid) TO annixe_publisher;
