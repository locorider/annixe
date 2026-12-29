CREATE SCHEMA hf;
REVOKE ALL ON SCHEMA hf FROM PUBLIC;
GRANT USAGE ON SCHEMA hf TO housefile_api;

CREATE TABLE hf.installation (
    schema_version integer PRIMARY KEY CHECK (schema_version=1),
    key_hash bytea NOT NULL CHECK (octet_length(key_hash)=32)
);
GRANT SELECT ON hf.installation TO housefile_api;

CREATE TABLE hf.members (
    tenant uuid NOT NULL,
    subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 255),
    role text NOT NULL CHECK (role IN ('owner','reviewer','viewer')),
    PRIMARY KEY (tenant, subject)
);
CREATE TABLE hf.properties (
    tenant uuid NOT NULL,
    id bigint NOT NULL,
    created timestamptz NOT NULL DEFAULT now(),
    header bytea NOT NULL,
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    PRIMARY KEY (tenant, id)
);
CREATE TABLE hf.property_access (
    tenant uuid NOT NULL,
    property_id bigint NOT NULL,
    subject text NOT NULL,
    full_access boolean NOT NULL DEFAULT false,
    PRIMARY KEY (tenant, property_id, subject),
    FOREIGN KEY (tenant, property_id) REFERENCES hf.properties,
    FOREIGN KEY (tenant, subject) REFERENCES hf.members ON DELETE CASCADE
);
CREATE TABLE hf.registers (
    tenant uuid NOT NULL,
    property_id bigint NOT NULL,
    data bytea NOT NULL,
    PRIMARY KEY (tenant, property_id),
    FOREIGN KEY (tenant, property_id) REFERENCES hf.properties
);
CREATE TABLE hf.documents (
    tenant uuid NOT NULL,
    property_id bigint NOT NULL,
    id bigint NOT NULL,
    created timestamptz NOT NULL DEFAULT now(),
    metadata bytea NOT NULL,
    original bytea NOT NULL,
    PRIMARY KEY (tenant, property_id, id),
    FOREIGN KEY (tenant, property_id) REFERENCES hf.properties
);
CREATE TABLE hf.document_access (
    tenant uuid NOT NULL,
    property_id bigint NOT NULL,
    document_id bigint NOT NULL,
    subject text NOT NULL,
    PRIMARY KEY (tenant, property_id, document_id, subject),
    FOREIGN KEY (tenant, property_id, subject) REFERENCES hf.property_access ON DELETE CASCADE,
    FOREIGN KEY (tenant, property_id, document_id) REFERENCES hf.documents ON DELETE CASCADE
);

CREATE FUNCTION hf.tenant() RETURNS uuid LANGUAGE sql STABLE
    RETURN nullif(current_setting('hf.tenant', true),'')::uuid;
CREATE FUNCTION hf.actor() RETURNS text LANGUAGE sql STABLE
    RETURN nullif(current_setting('hf.actor', true),'');

CREATE TABLE hf.audit (
    event bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT clock_timestamp(),
    tenant uuid NOT NULL DEFAULT hf.tenant(),
    actor text NOT NULL DEFAULT hf.actor(),
    request_id uuid NOT NULL DEFAULT current_setting('hf.request')::uuid,
    action text NOT NULL,
    property_id bigint,
    object_id bigint,
    version bigint,
    changed boolean NOT NULL
);
CREATE INDEX audit_history ON hf.audit(tenant, property_id, event DESC) WHERE changed;

DO $$
DECLARE
    tbl text;
BEGIN
    FOREACH tbl IN ARRAY ARRAY['members','properties','property_access','registers',
                                'documents','document_access','audit'] LOOP
        EXECUTE format('ALTER TABLE hf.%I ENABLE ROW LEVEL SECURITY', tbl);
        EXECUTE format('ALTER TABLE hf.%I FORCE ROW LEVEL SECURITY', tbl);
        EXECUTE format('CREATE POLICY tenant_boundary ON hf.%I AS RESTRICTIVE TO housefile_api
                        USING (tenant = hf.tenant()) WITH CHECK (tenant = hf.tenant())', tbl);
        EXECUTE format('CREATE POLICY provision ON hf.%I TO %I USING (true) WITH CHECK (true)',tbl,current_user);
    END LOOP;
END $$;

CREATE POLICY own_membership ON hf.members FOR SELECT TO housefile_api USING (subject=hf.actor());
CREATE POLICY own_grant ON hf.property_access FOR SELECT TO housefile_api USING (subject=hf.actor());
CREATE POLICY own_document ON hf.document_access FOR SELECT TO housefile_api USING (subject=hf.actor());

CREATE FUNCTION hf.role() RETURNS text LANGUAGE sql STABLE
    RETURN (SELECT role FROM hf.members WHERE tenant=hf.tenant() AND subject=hf.actor());
CREATE FUNCTION hf.full_access(pid bigint) RETURNS boolean LANGUAGE sql STABLE
    RETURN hf.role()='owner' OR EXISTS (
        SELECT FROM hf.property_access
        WHERE tenant=hf.tenant() AND subject=hf.actor() AND property_id=pid AND full_access);
CREATE FUNCTION hf.can_write(pid bigint) RETURNS boolean LANGUAGE sql STABLE
    RETURN hf.role() IN ('owner','reviewer') AND hf.full_access(pid);

CREATE POLICY see_property ON hf.properties FOR SELECT TO housefile_api
    USING (hf.role()='owner' OR EXISTS (SELECT FROM hf.property_access a WHERE a.property_id=id));
CREATE POLICY add_property ON hf.properties FOR INSERT TO housefile_api WITH CHECK (hf.role()='owner');
CREATE POLICY revise_property ON hf.properties FOR UPDATE TO housefile_api USING (hf.can_write(id));
CREATE POLICY see_register ON hf.registers FOR SELECT TO housefile_api USING (hf.full_access(property_id));
CREATE POLICY add_register ON hf.registers FOR INSERT TO housefile_api WITH CHECK (hf.role()='owner');
CREATE POLICY change_register ON hf.registers FOR UPDATE TO housefile_api USING (hf.can_write(property_id));
CREATE POLICY see_document ON hf.documents FOR SELECT TO housefile_api USING (
    hf.full_access(property_id) OR EXISTS (
        SELECT FROM hf.document_access a
        WHERE a.property_id=documents.property_id AND a.document_id=documents.id));
CREATE POLICY add_document ON hf.documents FOR INSERT TO housefile_api WITH CHECK (hf.can_write(property_id));
CREATE POLICY change_document ON hf.documents FOR UPDATE TO housefile_api USING (hf.can_write(property_id));
CREATE POLICY remove_document ON hf.documents FOR DELETE TO housefile_api USING (hf.role()='owner');
CREATE POLICY record_event ON hf.audit FOR INSERT TO housefile_api WITH CHECK (actor=hf.actor());
CREATE POLICY see_history ON hf.audit FOR SELECT TO housefile_api USING (changed AND hf.full_access(property_id));

GRANT SELECT ON hf.members, hf.property_access, hf.document_access TO housefile_api;
GRANT SELECT, INSERT, UPDATE (version) ON hf.properties TO housefile_api;
GRANT SELECT, INSERT, UPDATE (data) ON hf.registers TO housefile_api;
GRANT SELECT, INSERT, UPDATE (metadata), DELETE ON hf.documents TO housefile_api;
GRANT INSERT (action, property_id, object_id, version, changed),
    SELECT (event, at, action, property_id, object_id, version, changed) ON hf.audit TO housefile_api;
CREATE TABLE hf.access_history (
    event bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT clock_timestamp(),
    operator name NOT NULL DEFAULT session_user,
    relation name NOT NULL,
    operation text NOT NULL,
    previous jsonb,
    replacement jsonb
);
REVOKE ALL ON hf.access_history FROM PUBLIC, housefile_api;

CREATE FUNCTION hf.record_access_change() RETURNS trigger LANGUAGE plpgsql
    SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    INSERT INTO hf.access_history(relation, operation, previous, replacement)
    VALUES (TG_TABLE_NAME, TG_OP, to_jsonb(OLD), to_jsonb(NEW));
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION hf.record_access_change() FROM PUBLIC;
CREATE TRIGGER record_members AFTER INSERT OR UPDATE OR DELETE ON hf.members
    FOR EACH ROW EXECUTE FUNCTION hf.record_access_change();
CREATE TRIGGER record_properties AFTER INSERT OR UPDATE OR DELETE ON hf.property_access
    FOR EACH ROW EXECUTE FUNCTION hf.record_access_change();
CREATE TRIGGER record_documents AFTER INSERT OR UPDATE OR DELETE ON hf.document_access
    FOR EACH ROW EXECUTE FUNCTION hf.record_access_change();
