#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
pg_bin=$(pg_config --bindir)
export PATH="$pg_bin:$PATH"
export HF_FIXTURES="${HF_FIXTURES:-$HOME/.housefile-dev}"
export PGHOST="$HF_FIXTURES/socket" PGPORT=55437 PGUSER=hf_dev_admin PGDATABASE=housefile
unset PGSERVICE PGHOSTADDR PGPASSWORD PGOPTIONS PGSSLMODE HOUSEFILE_DATABASE_URL_FILE
export PYTHONDONTWRITEBYTECODE=1
export HOUSEFILE_MAIL_PYTHON="${HOUSEFILE_MAIL_PYTHON:-$(command -v python3)}"
if [[ -z "${HOUSEFILE_PDF_PYTHON:-}" && -x "$PWD/.local/pdf/bin/python" ]]; then
    export HOUSEFILE_PDF_PYTHON="$PWD/.local/pdf/bin/python"
fi
owner=10000000-0000-4000-8000-000000000001
export HOUSEFILE_ORIGIN="http://127.0.0.1:${HOUSEFILE_PORT:-8742}"
export HOUSEFILE_ISSUER=https://id.housefile.test HOUSEFILE_AUDIENCE=housefile-api
export HOUSEFILE_PUBLIC_KEY_FILE="$HF_FIXTURES/public.pem"
export HOUSEFILE_DATA_KEY_FILE="$HF_FIXTURES/data.key"
export HOUSEFILE_DATABASE_URL="postgres://housefile_api@localhost:$PGPORT/housefile?host=$PGHOST&sslmode=disable"

case "${1:-serve}" in
    token) exec python3 scripts/dev-token.py "$HF_FIXTURES/signing.pem" "$owner" owner-a ;;
    test)
        exec python3 - <<'PYTEST'
import os, socket, subprocess, sys, tempfile
with tempfile.TemporaryDirectory(dir="/tmp", prefix="hf-test.") as work:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = str(sock.getsockname()[1])
    env = dict(os.environ, HF_FIXTURES=work, HOUSEFILE_PORT=port)
    sys.exit(subprocess.call(["./scripts/dev.sh", "check"], env=env))
PYTEST
        ;;
    demo|serve|check) ;;
    *) echo 'Run ./scripts/dev.sh [demo|serve|token|test]' >&2; exit 2 ;;
esac

if [[ "${1:-}" == check && "$HF_FIXTURES" != /tmp/hf-test.???????? ]]; then exit 2; fi
if [[ "${1:-}" == check ]]; then unset HOUSEFILE_OLLAMA_MODEL OLLAMA_NO_CLOUD; fi
python3 - "$HF_FIXTURES" "$PGHOST" <<'PYDIR'
import os, pathlib, re, sys
for directory in sys.argv[1:]:
    path = pathlib.Path(directory)
    if not re.fullmatch(r"/[A-Za-z0-9/_ .-]+", directory) or ".." in path.parts:
        raise SystemExit("Choose an absolute path without URL or configuration delimiters.")
    path.mkdir(mode=0o700, exist_ok=True)
    stat = path.lstat()
    if path.is_symlink() or stat.st_uid != os.getuid() or stat.st_mode & 0o077:
        raise SystemExit(f"Use a private directory owned by your account: {directory}")
PYDIR
cargo build --locked
db="$HF_FIXTURES/db"
if [[ ! -f "$db/PG_VERSION" ]]; then
    for file in "$db" "$HF_FIXTURES/signing.pem" "$HOUSEFILE_PUBLIC_KEY_FILE" "$HOUSEFILE_DATA_KEY_FILE"; do
        if [[ -e "$file" || -L "$file" ]]; then
            echo "Incomplete installation. Restore the matching database and keys. Refusing to overwrite $file." >&2
            exit 1
        fi
    done
    openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out "$HF_FIXTURES/signing.pem" 2>"$HF_FIXTURES/keygen.log"
    openssl pkey -in "$HF_FIXTURES/signing.pem" -pubout -out "$HOUSEFILE_PUBLIC_KEY_FILE"
    openssl rand -out "$HOUSEFILE_DATA_KEY_FILE" 32
    initdb -D "$db" -U "$PGUSER" -A trust --no-locale -E UTF8 >"$HF_FIXTURES/initdb.log"
    printf "\nlisten_addresses = ''\nunix_socket_directories = '%s'\nunix_socket_permissions = 0700\nport = %s\n" "$PGHOST" "$PGPORT" >> "$db/postgresql.conf"
fi
pg_ctl -D "$db" -l "$HF_FIXTURES/postgres.log" -w start
cleanup() {
    if [[ -n "${server:-}" ]]; then
        kill -TERM "$server" 2>/dev/null || true
        wait "$server" || true
    fi
    pg_ctl -D "$db" -m fast -w stop
}
trap cleanup EXIT
if [[ "$(psql -XAt -d postgres -c "SELECT count(*) FROM pg_roles WHERE rolname='housefile_api'")" == 0 ]]; then
    createuser --no-superuser --no-createdb --no-createrole housefile_api
fi
if [[ "$(psql -XAt -d postgres -c "SELECT count(*) FROM pg_database WHERE datname='housefile'")" == 0 ]]; then
    createdb housefile
fi
if [[ "$(psql -XAt -c "SELECT to_regclass('hf.members') IS NULL")" == t ]]; then
    digest=$(openssl dgst -sha256 -r "$HOUSEFILE_DATA_KEY_FILE" | cut -d ' ' -f1)
    psql -Xq -1 -v ON_ERROR_STOP=1 -f backend/migrations/001_housefile.sql \
        -c "INSERT INTO hf.installation VALUES (1,decode('$digest','hex'))" \
        -c "INSERT INTO hf.members VALUES ('$owner','owner-a','owner')"
fi
if [[ "$(psql -XAt -c "SELECT count(*) FROM pg_roles WHERE rolname='annixe_publisher'")" == 0 ]]; then
    createuser --no-login --no-superuser --no-createdb --no-createrole annixe_publisher
fi
if [[ "$(psql -XAt -c "SELECT to_regclass('hf.events') IS NULL")" == t ]]; then
    psql -Xq -1 -v ON_ERROR_STOP=1 -f backend/migrations/002_events.sql
fi
log="$HF_FIXTURES/server.log"
target/debug/housefile >"$log" 2>&1 &
server=$!
trap 'exit 0' INT TERM
for _ in {1..100}; do
    if ! kill -0 "$server" 2>/dev/null; then cat "$log" >&2; exit 1; fi
    if grep -q 'housefile ready' "$log" && curl --noproxy '*' --max-time 1 -fs "$HOUSEFILE_ORIGIN/readyz" >/dev/null; then
        break
    fi
    sleep .1
done
if ! kill -0 "$server" || ! grep -q 'housefile ready' "$log"; then
    echo "Housefile did not start. See $log" >&2
    exit 1
fi
curl --noproxy '*' --max-time 1 -fs "$HOUSEFILE_ORIGIN/readyz" >/dev/null
if [[ "${1:-}" == check ]]; then
    python3 scripts/example.py
    demo_id=$(psql -XAt -v ON_ERROR_STOP=1 -c "SELECT id FROM hf.properties WHERE tenant='$owner'")
    python3 scripts/check_workflows.py "$demo_id" samples/workflow-tests.json --demo
    if [[ "${HOUSEFILE_BROWSER_TEST:-}" == 1 ]]; then
        psql -Xq -v ON_ERROR_STOP=1 -c "INSERT INTO hf.members VALUES ('$owner','ui-check','owner')"
        psql -Xq -v ON_ERROR_STOP=1 -c "INSERT INTO hf.members VALUES ('$owner','flow-check','owner'),('$owner','svc-check','owner'),('$owner','fc-check','owner'),('$owner','acct-check','owner'),('$owner','mcp-check','owner'),('$owner','audit-check','owner')"
        node tests/workspace.cjs
        node tests/workflows.cjs
        node tests/services.cjs
        node tests/forecast.cjs
        node tests/accounting.cjs
        node tests/mcp.mjs
        node tests/audit.cjs
    fi
    python3 tests/rust_api.py
    python3 tests/rust_access.py
    python3 tests/rust_portfolio.py
    python3 tests/rust_tenancies.py
    python3 tests/rust_ollama.py
    python3 tests/rust_building.py
    python3 tests/rust_maintenance.py
    python3 tests/rust_finance.py
    python3 tests/rust_intelligence.py
    python3 tests/rust_workflows.py
    python3 tests/rust_services.py
    python3 tests/rust_mail.py
    python3 tests/rust_connectors.py
    python3 tests/rust_forecast.py
    python3 tests/rust_accounting.py
    python3 tests/rust_audit.py
    "${ANNIXE_EVENTS_PYTHON:-python3}" tests/rust_events.py
    python3 tests/rust_restore.py
else
    if [[ "${1:-}" == demo ]]; then python3 scripts/example.py; fi
    echo "Open $HOUSEFILE_ORIGIN and run ./scripts/dev.sh token in a second terminal."
    echo "Press Control-C to stop Housefile and its private database."
    wait "$server"
    server=
fi
