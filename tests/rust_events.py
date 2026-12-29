"""Exercise the audit outbox on the private PostgreSQL cluster from dev.sh test."""

from contextlib import contextmanager
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import publish_events


def disposable():
    fixtures = Path(os.environ["HF_FIXTURES"])
    if (not fixtures.match("/tmp/hf-test.????????")
            or os.environ["PGHOST"] != str(fixtures / "socket")
            or os.environ["PGUSER"] != "hf_dev_admin"
            or os.environ["PGDATABASE"] != "housefile"):
        raise RuntimeError("Run these tests via ./scripts/dev.sh test.")


class Events(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        disposable()

    def setUp(self):
        self.tenant, self.other = str(uuid4()), str(uuid4())
        self.role = "worker_" + uuid4().hex
        self.sql("""
            CREATE ROLE :"worker" LOGIN IN ROLE annixe_publisher;
            INSERT INTO hf.publishers VALUES (:'tenant', :'worker', :'topic');
            INSERT INTO hf.members VALUES (:'tenant','owner','owner'),(:'other','owner','owner'),
                                          (:'tenant','read','viewer');
        """)

    def command(self, role):
        args = ["psql", "-XqAt", "-U", role, "-v", "ON_ERROR_STOP=1"]
        for key, value in {"tenant": self.tenant, "other": self.other, "worker": self.role,
                           "topic": "audit." + self.tenant, "request": str(uuid4())}.items():
            args.extend(["-v", f"{key}={value}"])
        return args

    def sql(self, statement, role="hf_dev_admin", expected_error=None):
        result = subprocess.run(self.command(role), input=statement, text=True,
                                capture_output=True, timeout=6)
        if expected_error:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(expected_error, result.stderr)
        else:
            self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout.strip()

    @contextmanager
    def snapshot(self, role, start, finish):
        # Keep the first session open while another backend commits a competing transaction.
        with subprocess.Popen(self.command(role), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, text=True) as process:
            try:
                process.stdin.write("BEGIN ISOLATION LEVEL REPEATABLE READ;\n" + start + "\n")
                process.stdin.flush()
                self.assertTrue(select.select([process.stdout], [], [], 5)[0])
                self.assertEqual(process.stdout.readline().strip(), "ready")
                yield
                _, errors = process.communicate(finish + "\nCOMMIT;\n", timeout=5)
                self.assertEqual(process.returncode, 0, errors)
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()

    def seed(self):
        self.sql("""
            INSERT INTO hf.audit(tenant,actor,request_id,action,changed) VALUES
             (:'tenant','private@example.test',gen_random_uuid(),'Viewed journal',false),
             (:'other','private@example.test',gen_random_uuid(),'Viewed journal',false),
             (:'tenant','private@example.test',gen_random_uuid(),'Arbitrary private input',true);
        """)

    def test_isolation_immutable_history_and_actor_redaction(self):
        self.seed()
        rows = json.loads(self.sql("""
            SELECT json_agg(e ORDER BY seq) FROM hf.events e WHERE tenant IN (:'tenant', :'other');
        """))
        self.assertEqual(len(rows), 3)
        first, foreign, last = rows
        self.assertEqual(first["action"], "Viewed journal")
        self.assertEqual(last["action"], "Changed record")
        self.assertEqual(first["actor_id"], last["actor_id"])
        self.assertNotEqual(first["actor_id"], foreign["actor_id"])
        self.assertNotIn("private", json.dumps(rows))
        for actor, count in [("owner", "2"), ("read", "0")]:
            result = self.sql(f"""
                BEGIN;
                SET LOCAL hf.tenant=:'tenant';
                SET LOCAL hf.actor='{actor}';
                SELECT count(*) FROM hf.events;
                COMMIT;
            """, "housefile_api")
            self.assertEqual(result, count)
        for table in ["events", "audit"]:
            for operation in ["UPDATE hf.%s SET changed=false", "DELETE FROM hf.%s", "TRUNCATE hf.%s CASCADE"]:
                self.sql(operation % table, expected_error="append-only")
                self.sql(operation % table, "housefile_api", "permission denied")
        for table in ["events", "audit", "event_namespace", "event_offsets", "publishers", "registers"]:
            self.sql(f"SELECT * FROM hf.{table}", self.role, "permission denied")
        self.sql("SELECT * FROM hf.publisher_next()", "housefile_api", "permission denied")
        message = self.sql("SET hf.tenant=:'other'; SELECT envelope FROM hf.publisher_next()", self.role)
        self.assertEqual(json.loads(message)["tenant"], self.tenant)
        self.assertNotIn("private", message)
        self.assertNotIn("audit_event", message)

    def test_insert_and_publication_rollback_together(self):
        self.sql("""
            BEGIN;
            INSERT INTO hf.audit(tenant, actor, request_id, action, changed)
            VALUES (:'tenant','owner',:'request','Viewed journal',false);
            ROLLBACK;
        """)
        for table in ["audit", "events"]:
            self.assertEqual(self.sql(f"SELECT count(*) FROM hf.{table} WHERE tenant=:'tenant'"), "0")
        self.sql("""
            BEGIN;
            ALTER TABLE hf.events ADD CONSTRAINT reject_event_for_test
                CHECK (tenant<>:'tenant'::uuid) NOT VALID;
            INSERT INTO hf.audit(tenant,actor,request_id,action,changed)
            VALUES (:'tenant','owner',:'request','Viewed journal',false);
        """, expected_error="reject_event_for_test")
        self.assertEqual(self.sql("SELECT count(*) FROM hf.audit WHERE tenant=:'tenant'"), "0")

    def test_overlapping_reads_both_commit(self):
        start = """
            SET LOCAL hf.tenant=:'tenant';
            SET LOCAL hf.actor='owner';
            SET LOCAL hf.request=:'request';
            SELECT 'ready' FROM hf.members WHERE subject='owner';
        """
        record = "INSERT INTO hf.audit(action,changed) VALUES ('Viewed journal',false);"
        with self.snapshot("housefile_api", start, record):
            self.sql("BEGIN ISOLATION LEVEL REPEATABLE READ;" + start + record + "COMMIT;", "housefile_api")
        self.assertEqual(self.sql("""
            SELECT count(*), count(DISTINCT actor_id), count(DISTINCT event_id)
            FROM hf.events WHERE tenant=:'tenant';
        """), "2|1|2")

    def test_one_publisher_per_stream_does_not_block_appends(self):
        self.seed()
        with self.snapshot(self.role, "SELECT 'ready' FROM hf.publisher_next();", ""):
            self.sql("SELECT * FROM hf.publisher_next()", self.role, "Another publisher")
            self.sql("""
                SET lock_timeout='1s';
                INSERT INTO hf.audit(tenant,actor,request_id,action,changed)
                VALUES (:'tenant','owner',gen_random_uuid(),'Viewed journal',false);
            """)
        self.assertEqual(self.sql("SELECT count(*) FROM hf.events WHERE tenant=:'tenant'"), "3")

    def test_checkpoint_gaps_duplicate_ack_and_replay(self):
        self.seed()
        first, last = json.loads(self.sql("""
            SELECT json_agg(e ORDER BY seq) FROM hf.events e WHERE tenant=:'tenant';
        """))
        self.assertGreater(last["seq"], first["seq"] + 1)
        read = "SELECT envelope->>'event_id' FROM hf.publisher_next()"
        replay = "SELECT envelope->>'event_id' FROM hf.publisher_next(1)"
        ack = "SELECT hf.publisher_ack('%s')"
        self.sql(ack % last["event_id"], self.role, "Invalid event")
        self.assertEqual(self.sql(read, self.role), first["event_id"])
        self.sql("BEGIN; " + ack % first["event_id"] + "; ROLLBACK;", self.role)
        self.assertEqual(self.sql(read, self.role), first["event_id"])
        self.assertEqual(self.sql(replay, self.role), "")
        self.sql(ack % first["event_id"], self.role)
        self.sql(ack % first["event_id"], self.role, "Invalid event")
        self.assertEqual(self.sql(read, self.role), last["event_id"])
        self.sql(ack % last["event_id"], self.role)
        self.assertEqual(self.sql(read, self.role), "")
        self.assertEqual(self.sql(replay, self.role), first["event_id"])
        self.assertEqual(self.sql(read, self.role), "")

    @unittest.skipUnless(os.getenv("ANNIXE_KAFKA_SMOKE") == "1", "Optional Kafka protocol test")
    def test_kafka_protocol_with_local_broker(self):
        from confluent_kafka import Consumer, Producer, TopicPartition

        self.seed()
        original = json.loads(self.sql("""
            SELECT json_agg(json_build_array(seq,event_id) ORDER BY seq)
            FROM hf.events WHERE tenant=:'tenant';
        """))
        topic = "audit." + self.tenant
        # The mock cluster belongs to this producer. Keep it alive across CLI restarts.
        broker = Producer({"test.mock.num.brokers": 1, "log_level": 0})
        metadata = broker.list_topics(topic, timeout=5)
        self.assertEqual(len(metadata.brokers), 1)
        endpoint = next(iter(metadata.brokers.values()))
        self.assertEqual(endpoint.host, "127.0.0.1")
        bootstrap = f"127.0.0.1:{endpoint.port}"
        with tempfile.NamedTemporaryFile(mode="w", dir=os.environ["HF_FIXTURES"]) as dsn:
            dsn.write(f"dbname=housefile user={self.role} host={os.environ['PGHOST']} port={os.environ['PGPORT']}")
            dsn.flush()
            env = dict(os.environ, ANNIXE_EVENTS_DSN_FILE=dsn.name, ANNIXE_KAFKA_BROKERS=bootstrap)
            command = [sys.executable, "-B", publish_events.__file__, "--local"]
            for args in [["--limit", "1"], [], ["--replay", str(original[0][0]), str(original[-1][0])]]:
                subprocess.run(command + args, env=env, check=True, timeout=25, stdout=subprocess.PIPE)
        consumer = Consumer({"bootstrap.servers": bootstrap, "group.id": self.tenant,
                             "enable.auto.commit": False, "allow.auto.create.topics": False})
        received = []
        try:
            consumer.assign([TopicPartition(topic, i, 0) for i in metadata.topics[topic].partitions])
            deadline = time.monotonic() + 10
            while len(received) < 4 and time.monotonic() < deadline:
                msg = consumer.poll(0.5)
                if msg is None:
                    continue
                self.assertIsNone(msg.error())
                self.assertEqual(msg.key(), self.tenant.encode())
                self.assertNotIn(b"private", msg.value())
                self.assertEqual(dict(msg.headers())["annixe-replay"], b"0" if len(received) < 2 else b"1")
                event = json.loads(msg.value())
                self.assertEqual(event["schema"], "annixe.audit.v1")
                received.append([event["seq"], event["event_id"]])
        finally:
            consumer.close()
        self.assertEqual(received, original * 2)
        cursor = self.sql("SELECT acknowledged FROM hf.event_offsets WHERE tenant=:'tenant'")
        self.assertEqual(int(cursor), original[-1][0])


class Publisher(unittest.TestCase):
    def test_kafka_failure_and_redelivery(self):
        class Queue:
            event = {"tenant": str(uuid4()), "event_id": str(uuid4()), "seq": 18}
            ack = 0

            @contextmanager
            def transaction(self):
                yield

            def execute(self, query, params):
                if "publisher_ack" in query:
                    self.ack += 1
                return self

            def fetchone(self):
                return "annixe.test", self.event

        class Endpoint:
            def __init__(self, mode):
                self.mode = mode

            def produce(self, topic, **args):
                sent.append((topic, args["key"], args["value"]))
                if self.mode != "timeout":
                    args["on_delivery"](self.mode, None)

            def flush(self, _timeout):
                return int(self.mode == "timeout")

        sent, db = [], Queue()
        for fault in ["unavailable", "timeout"]:
            with self.assertRaises(RuntimeError):
                publish_events.publish_one(db, Endpoint(fault))
            self.assertEqual(db.ack, 0)
        self.assertEqual(publish_events.publish_one(db, Endpoint(None)), 18)
        self.assertEqual(publish_events.publish_one(db, Endpoint(None), 17, 18), 18)
        self.assertIsNone(publish_events.publish_one(db, Endpoint(None), 17, 17))
        self.assertEqual(db.ack, 1)
        self.assertEqual(len(sent), 4)
        self.assertEqual(len(set(sent)), 1)

    def test_plaintext_is_explicit_and_loopback_only(self):
        with patch.dict(os.environ, {"ANNIXE_KAFKA_BROKERS": "broker.example:9092"}, clear=True):
            with self.assertRaises(publish_events.ConfigurationError):
                publish_events.kafka_settings(True)
            with self.assertRaises(publish_events.ConfigurationError):
                publish_events.kafka_settings(False)
            os.environ["ANNIXE_KAFKA_BROKERS"] = "127.0.0.1:9092"
            options = publish_events.kafka_settings(True)
            self.assertTrue(options["enable.idempotence"])
            self.assertEqual(options["acks"], "all")
            with tempfile.NamedTemporaryFile(mode="w") as fixture:
                fixture.write("test-password")
                fixture.flush()
                os.environ.update(ANNIXE_KAFKA_BROKERS="broker.example.test:9093",
                                  ANNIXE_KAFKA_CA=fixture.name,
                                  ANNIXE_KAFKA_USERNAME="test-worker",
                                  ANNIXE_KAFKA_PASSWORD_FILE=fixture.name)
                secure = publish_events.kafka_settings(False)
                self.assertEqual(secure["security.protocol"], "SASL_SSL")
                self.assertTrue(secure["enable.ssl.certificate.verification"])
                self.assertEqual(secure["ssl.endpoint.identification.algorithm"], "https")
                self.assertEqual(secure["sasl.mechanism"], "SCRAM-SHA-512")
                os.chmod(fixture.name, 0o640)
                with self.assertRaises(publish_events.ConfigurationError):
                    publish_events.kafka_settings(False)


if __name__ == "__main__":
    unittest.main()
