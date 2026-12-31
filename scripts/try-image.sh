#!/bin/sh
# Starts an image once with an empty database: as itself, as the demo, and with the sample workspace.
#   sh scripts/try-image.sh IMAGE
set -eu
image=$1
postgres=$(sed -n 's/^    image: \(postgres:.*\)$/\1/p' compose.yaml)
[ -n "$postgres" ]

# The machine may use Docker for something else as well, so everything here has a name of its own.
try=notedeh-try-$$-$(date +%s)
clean() {
  docker rm -fv "$try-app" "$try-demo" "$try-sample" "$try-db" >/dev/null 2>&1 || true
  docker network rm "$try" >/dev/null 2>&1 || true
}
trap clean EXIT
trap 'exit 1' INT TERM

echo "Starting it once"
docker network create "$try" >/dev/null
docker run -d --name "$try-db" --network "$try" -e POSTGRES_USER=noteit -e POSTGRES_PASSWORD=try -e POSTGRES_DB=noteit "$postgres" >/dev/null
tries=0
until docker exec "$try-db" pg_isready -q -U noteit -d noteit -h 127.0.0.1; do
  tries=$((tries + 1)); [ $tries -lt 60 ] || { docker logs "$try-db"; exit 1; }
  sleep 1
done
# As itself, as the demo (demo/compose.yaml), and with the sample workspace (try/compose.yaml).
start() {
  name=$1; shift
  docker exec "$try-db" createdb -U noteit "$name"
  docker run -d --name "$try-$name" --network "$try" --init --read-only --cap-drop ALL --security-opt no-new-privileges:true \
    -e "DATABASE_URL=postgres://noteit:try@$try-db:5432/$name" "$image" "$@" >/dev/null
  tries=0
  until [ "$(docker inspect -f '{{.State.Health.Status}}' "$try-$name")" = healthy ]; do
    tries=$((tries + 1)); [ $tries -lt 60 ] || { docker logs "$try-$name"; exit 1; }
    sleep 1
  done
  docker exec "$try-$name" wget -qO /dev/null http://127.0.0.1:3000/
}
start app
start demo node server/demo/door.ts
docker exec "$try-demo" node -e "fetch('http://127.0.0.1:3000/demo/start', { method: 'POST', redirect: 'manual' }).then((answer) => process.exit(answer.status === 303 ? 0 : 1))" || { docker logs "$try-demo"; exit 1; }
start sample sh -c "node server/demo/fill.ts && exec node server/main.ts"
echo "It works"
