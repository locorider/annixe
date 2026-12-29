# Audit events and Kafka

Every committed insert into `hf.audit` creates an event in PostgreSQL. The same transaction commits the business change, audit row and event. Failure at any step rolls them all back. Owners can review and export a property's events while Kafka is offline or absent. Reading or exporting the trail creates its own audit entry. Pagination keeps the first page's cutoff so these new entries appear on refresh.

The optional [publisher](../scripts/publish_events.py) copies committed events to Kafka. It runs outside the web service. Stopping it leaves new events in PostgreSQL. The first run includes historical events, so check the destination, access controls and retention before starting a worker.

The trail covers actions recorded in `hf.audit`. It omits rolled-back attempts and the separate `hf.access_history` log. Keep identity provider, proxy and database logs for denied requests and administrative activity. The trail contains no before-and-after business records. Restore the database and keys to recover the application.

## Upgrade an existing database

Back up the database and matching keys. Test the upgrade on a restored copy and allow room for the history, indexes and write-ahead log. Schedule a maintenance window. [Migration 002](../backend/migrations/002_events.sql) locks `hf.audit` against writes while it copies existing audit rows in tenant and audit ID order and installs the insert trigger. Pause the application first, including readers that log access.

1. Confirm [migration 001](../backend/migrations/001_housefile.sql) is installed. Keep the original migration identity. A database administrator creates the following group once, even if Kafka will remain off. For an existing role, verify that only dedicated publisher logins inherit it.

   ```sql
   CREATE ROLE annixe_publisher NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
   ```
2. As the original migration identity, point `psql` at the target database. Confirm `SELECT to_regclass('hf.events');` returns null. Run the migration once in a single transaction.

   ```sh
   psql -X -1 -v ON_ERROR_STOP=1 -f backend/migrations/002_events.sql
   ```
3. Compare both counts and check for zero missing rows before restarting the upgraded service.

   ```sql
   SELECT (SELECT count(*) FROM hf.audit) AS audited,
          (SELECT count(*) FROM hf.events) AS recorded,
          (SELECT count(*) FROM hf.audit a
           LEFT JOIN hf.events e ON e.audit_event=a.event
           WHERE e.event_id IS NULL) AS missing;
   ```

If migration fails, the transaction aborts. Resolve the error before retrying. If the new tables already exist, inspect the deployment state before proceeding. Keep `hf.event_namespace`, event IDs, sequence state, publisher bindings and offsets in backups. Disable workers during recovery. Check restored bindings and reconcile delivered events before restarting.

## Configure a publisher

Use one dedicated login, Kafka principal and topic per tenant. Create the topic in advance with a fixed partition count and a replication policy appropriate for the deployment. Disable compaction because all records for a tenant share a key. Grant the producer only the rights needed to write to that topic. Limit readers to the approved audit consumers.

Create the PostgreSQL login as a database administrator. Set credentials through the deployment's secret manager. Run the insert as the migration identity. Replace the sample UUID with the authorised tenant and use the exact Kafka topic name.

```sql
CREATE ROLE annixe_worker_example LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
    NOREPLICATION NOBYPASSRLS IN ROLE annixe_publisher;
INSERT INTO hf.publishers(tenant,login_role,topic)
VALUES ('10000000-0000-4000-8000-000000000001','annixe_worker_example','annixe.example.audit.v1');
```

The publisher can call two [security-definer functions](https://www.postgresql.org/docs/current/sql-createfunction.html). It cannot query the event tables directly. PostgreSQL binds the stream to `session_user`, so use a dedicated connection. Remove the binding before dropping or reusing a login. Changing a binding preserves the tenant's delivery position. [Row policies](https://www.postgresql.org/docs/current/sql-createpolicy.html) restrict the application's event queries to owners in their tenant.

Install the publisher separately from the Rust service.

```sh
python3 -m venv .local/events
.local/events/bin/python -m pip install --only-binary=:all: -r scripts/requirements-events.txt
```

Mount two single-line files, owned by the worker and readable only by it, at absolute paths. Use regular files with mode `0400` or `0600`. The Kafka password file contains just the password. The database connection file uses [PostgreSQL certificate and hostname verification](https://www.postgresql.org/docs/current/libpq-ssl.html). Substitute the actual secret in the protected file.

```text
host=db.example.test port=5432 dbname=housefile user=annixe_worker_example password=REPLACE sslmode=verify-full sslrootcert=/etc/annixe/postgres-ca.pem
```

Set the following variables in the worker environment. Leave `PGHOSTADDR` and `PGSERVICE` unset. Use a trusted Kafka CA and SCRAM-SHA-512 or SCRAM-SHA-256.

```sh
export ANNIXE_EVENTS_DSN_FILE=/run/annixe/publisher.dsn
export ANNIXE_KAFKA_BROKERS=broker.example.test:9093
export ANNIXE_KAFKA_CA=/etc/annixe/kafka-ca.pem
export ANNIXE_KAFKA_USERNAME=annixe_worker_example
export ANNIXE_KAFKA_PASSWORD_FILE=/run/annixe/kafka.secret
export ANNIXE_KAFKA_MECHANISM=SCRAM-SHA-512
.local/events/bin/python scripts/publish_events.py --limit 100
```

Run one supervised worker per tenant with `--watch` for continuous delivery. It polls once per second when caught up and backs off from one to 60 seconds on delivery failures. For a single run, `--limit` accepts 1 through 10,000 and defaults to 100.

For disposable tests only, `--local` accepts a PostgreSQL Unix socket directory and plaintext Kafka bootstrap addresses on `127.0.0.1`. Use a trusted broker that advertises only loopback listeners.

Run `./scripts/dev.sh test` for the database and simulated delivery tests. With the publisher dependencies installed, the following command also checks the CLI, restart, replay and consumer output against librdkafka's temporary loopback broker. Test credentials, certificate verification and broker permissions separately in staging.

```sh
ANNIXE_KAFKA_SMOKE=1 ANNIXE_EVENTS_PYTHON="$PWD/.local/events/bin/python" ./scripts/dev.sh test
```

## Consume and replay

Each message uses the tenant UUID as its UTF-8 key. The UTF-8 JSON value has the following shape. Preserve 64-bit integers when parsing it.

```json
{
  "schema": "annixe.audit.v1",
  "tenant": "10000000-0000-4000-8000-000000000001",
  "seq": 47,
  "event_id": "6c92a2a2-cc99-4604-8495-7aefe1368810",
  "at": "2026-12-01T10:00:00.000000Z",
  "request_id": "320a7232-f2c3-4d00-8a36-60828db40eb8",
  "actor_id": "8c405918-6273-48c3-967e-f57d7165b6c8",
  "action": "Viewed journal",
  "property_id": 9,
  "object_id": null,
  "version": 12,
  "changed": false
}
```

`at` records the audit time in UTC. `property_id`, `object_id` and `version` may be null. `actor_id` is a stable pseudonym scoped to one installation and tenant. The stream excludes login names, documents, free text, contact details and amounts. Unrecognised action labels become `Changed record` or `Accessed record`. Treat the identifiers and activity patterns as sensitive. Limit access to exports, topics and backups.

**Deduplicate on `(tenant, event_id)`.** The worker sends one record at a time with [producer idempotence and acknowledgements from all in-sync replicas](https://docs.confluent.io/platform/current/clients/librdkafka/html/md_CONFIGURATION.html). It advances the PostgreSQL cursor only after a successful [delivery callback](https://docs.confluent.io/kafka-clients/python/current/overview.html). A crash between broker delivery and the database commit can cause a duplicate. This is [at-least-once delivery](https://kafka.apache.org/44/design/design/).

Live delivery follows `seq` within each tenant. Other tenants and rollbacks leave gaps in the shared sequence. To replay previously acknowledged records, pause the live worker and supply an inclusive range spanning at most 10,000 sequence numbers.

```sh
.local/events/bin/python scripts/publish_events.py --replay 40 60
```

Replay skips gaps and unacknowledged events. It leaves event IDs and the delivery cursor intact. The Kafka header `annixe-replay` carries ASCII `1` during replay and `0` during live delivery.

## Operations and limits

Monitor disk capacity, retry logs and the age of the oldest pending event. Use this query as the migration identity. Counting actual rows avoids treating sequence gaps as a backlog.

```sql
SELECT p.tenant, count(e.seq) AS pending, min(e.at) AS oldest_pending
FROM hf.publishers p
LEFT JOIN hf.event_offsets o USING (tenant)
LEFT JOIN hf.events e ON e.tenant=p.tenant AND e.seq>coalesce(o.acknowledged,0)
GROUP BY p.tenant;
```

Publishing never deletes history. PostgreSQL rejects updates, deletes and truncation of both audit tables. A privileged administrator can still disable triggers or change the schema, and the database trusts the worker to report broker acknowledgements. Keep independent, access-controlled archives if tamper resistance is required. Set retention, recovery tests and access reviews for the deployment.
