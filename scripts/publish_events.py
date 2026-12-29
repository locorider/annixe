"""Publish committed Annixe audit events through a dedicated PostgreSQL login."""

import argparse
import json
import os
from pathlib import Path
import re
import stat
import sys
import time
from uuid import UUID


class ConfigurationError(ValueError):
    pass


def private_file(variable):
    path = Path(os.environ.get(variable, ""))
    try:
        info = path.lstat()
        if (not path.is_absolute() or not stat.S_ISREG(info.st_mode)
                or info.st_uid != os.geteuid() or info.st_mode & 0o077 or info.st_size > 8192):
            raise ConfigurationError
        text = path.read_text(encoding="utf-8").rstrip("\r\n")
        if not text or not text.isprintable():
            raise ConfigurationError
        return text
    except (OSError, ValueError):
        raise ConfigurationError(f"Set {variable} to an absolute, private, single-line file.") from None


def database_settings(local):
    from psycopg.conninfo import conninfo_to_dict

    if os.environ.get("PGHOSTADDR") or os.environ.get("PGSERVICE"):
        raise ConfigurationError("Unset PGHOSTADDR and PGSERVICE to use the configured database host.")
    try:
        config = conninfo_to_dict(private_file("ANNIXE_EVENTS_DSN_FILE"))
    except ConfigurationError:
        raise
    except Exception:
        raise ConfigurationError("Check the event publisher connection string.") from None
    allowed = {"dbname", "user", "password", "host", "port", "sslmode", "sslrootcert"}
    host = config.get("host", "")
    if (set(config) - allowed or not config.get("user") or not config.get("dbname")
            or not host or "," in host or config["user"] in {"housefile_api", "annixe_publisher"}):
        raise ConfigurationError("Use an individual publisher login and one explicit database host.")
    if local:
        if not host.startswith("/"):
            raise ConfigurationError("Local testing requires a private PostgreSQL socket directory.")
    elif host.startswith("/") or config.get("sslmode") != "verify-full" or not config.get("sslrootcert"):
        raise ConfigurationError("Use sslmode=verify-full and a trusted PostgreSQL root certificate.")
    return dict(config, autocommit=True, connect_timeout=5, application_name="annixe_events",
                gssencmode="disable",
                options="-c search_path=pg_catalog -c statement_timeout=5000 "
                        "-c idle_in_transaction_session_timeout=20000")


def kafka_settings(local):
    brokers = os.environ.get("ANNIXE_KAFKA_BROKERS", "")
    endpoints = brokers.split(",")
    if not 1 <= len(endpoints) <= 12:
        raise ConfigurationError("Set ANNIXE_KAFKA_BROKERS to up to twelve host:port pairs.")
    for item in endpoints:
        host, _, port = item.partition(":")
        if (not re.fullmatch(r"[A-Za-z0-9.-]{1,253}", host) or not re.fullmatch(r"[0-9]{1,5}", port)
                or not 1 <= int(port) <= 65535 or (local and host != "127.0.0.1")):
            raise ConfigurationError("Use host:port endpoints. Local testing requires 127.0.0.1.")
    config = {
        "bootstrap.servers": brokers,
        "client.id": "annixe-audit-v1",
        "allow.auto.create.topics": False,
        "enable.idempotence": True,
        "acks": "all",
        "max.in.flight.requests.per.connection": 1,
        "message.timeout.ms": 8000,
        "socket.timeout.ms": 5000,
        "log_level": 0,
    }
    if local:
        return {**config, "security.protocol": "PLAINTEXT"}
    username = os.environ.get("ANNIXE_KAFKA_USERNAME")
    ca = os.environ.get("ANNIXE_KAFKA_CA")
    mechanism = os.environ.get("ANNIXE_KAFKA_MECHANISM", "SCRAM-SHA-512")
    if (not username or not ca or not Path(ca).is_file()
            or mechanism not in {"SCRAM-SHA-512", "SCRAM-SHA-256"}):
        raise ConfigurationError("Configure a Kafka username, trusted CA file and SCRAM mechanism.")
    return {
        **config, "security.protocol": "SASL_SSL", "sasl.mechanism": mechanism,
        "sasl.username": username, "sasl.password": private_file("ANNIXE_KAFKA_PASSWORD_FILE"),
        "ssl.ca.location": ca, "enable.ssl.certificate.verification": True,
        "ssl.endpoint.identification.algorithm": "https",
    }


def publish_one(db, producer, replay_seq=None, last=None):
    with db.transaction():
        row = db.execute("SELECT topic,envelope FROM hf.publisher_next(%s)", (replay_seq,)).fetchone()
        if not row:
            return None
        topic, event = row
        if last is not None and event["seq"] > last:
            return None
        event_id = UUID(event["event_id"])
        key = str(UUID(event["tenant"])).encode()
        receipts = []
        producer.produce(
            topic,
            key=key,
            value=json.dumps(event, separators=(",", ":"), allow_nan=False).encode(),
            headers=[("annixe-replay", b"1" if replay_seq is not None else b"0")],
            on_delivery=lambda error, _message: receipts.append(error),
        )
        # An uncertain acknowledgement leaves the cursor unchanged, even if Kafka wrote the record.
        if producer.flush(10) != 0 or receipts != [None]:
            raise RuntimeError("Kafka delivery was not confirmed")
        if replay_seq is None:
            db.execute("SELECT hf.publisher_ack(%s)", (event_id,))
    return event["seq"]


def run(args):
    import psycopg
    from confluent_kafka import Producer

    db_options = database_settings(args.local)
    kafka_options = kafka_settings(args.local)
    delay = 1
    while True:
        try:
            producer = Producer(kafka_options)
            with psycopg.connect(**db_options) as db:
                if args.replay:
                    first, last = args.replay
                    count = 0
                    while first <= last:
                        seq = publish_one(db, producer, first, last)
                        if seq is None:
                            break
                        first = seq + 1
                        count += 1
                    print(f"Replayed {count} events.")
                    return
                count = 0
                while args.watch or count < args.limit:
                    if publish_one(db, producer):
                        count += 1
                    elif args.watch:
                        time.sleep(1)
                    else:
                        break
                    delay = 1
                print(f"Published {count} events.")
                return
        except Exception:
            if not args.watch:
                raise
            print(f"Publisher paused. Retrying in {delay} seconds.", file=sys.stderr, flush=True)
            time.sleep(delay)
            delay = min(delay * 2, 60)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--local", action="store_true", help="Use a trusted loopback test broker and Unix socket.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--watch", action="store_true", help="Poll continuously and retry failures.")
    mode.add_argument("--replay", nargs=2, type=int, metavar=("FIRST", "LAST"),
                      help="Republish an inclusive range of previously acknowledged events.")
    parser.add_argument("--limit", type=int, default=100, help="Maximum number of events in a single run.")
    args = parser.parse_args()
    if not 1 <= args.limit <= 10000:
        parser.error("Choose a limit of 1 to 10,000.")
    if args.replay:
        first, last = args.replay
        if first < 1 or last < first or last - first >= 10000:
            parser.error("Choose 1 to 10,000 consecutive acknowledged events.")
    try:
        run(args)
    except ConfigurationError as exc:
        parser.error(str(exc))
    except ImportError:
        parser.error("Install scripts/requirements-events.txt in the publisher environment.")
    except KeyboardInterrupt:
        return 130
    except Exception:
        print("Publishing stopped. Check the database role, Kafka connection and event cursor.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
