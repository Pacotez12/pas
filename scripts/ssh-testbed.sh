#!/usr/bin/env bash
set -euo pipefail

name="pas-ssh-test"
network_name="pas-ssh-test-internal"
cache_dir="${XDG_CACHE_HOME:-$HOME/.cache}/pas-ssh-test"
key_file="$cache_dir/id_ed25519"
known_hosts_file="$cache_dir/known_hosts"
containerfile="$cache_dir/Containerfile"
mode_file="$cache_dir/mode"

usage() {
  echo "Uso: $0 up [--offline]|down" >&2
  exit 2
}

up() {
  local mode="online"
  if [[ "${2:-}" == "--offline" ]]; then
    mode="offline"
  elif [[ -n "${2:-}" ]]; then
    usage
  fi
  mkdir -p "$cache_dir"
  chmod 700 "$cache_dir"
  if [[ ! -f "$key_file" ]]; then
    ssh-keygen -q -t ed25519 -N '' -f "$key_file"
  fi
  chmod 600 "$key_file"
  chmod 644 "$key_file.pub"
  touch "$known_hosts_file"
  chmod 600 "$known_hosts_file"
  ssh-keygen -q -R "[127.0.0.1]:2222" -f "$known_hosts_file" >/dev/null 2>&1 || true

  if podman container exists "$name" && [[ "$(cat "$mode_file" 2>/dev/null || true)" == "$mode" ]]; then
    podman start "$name" >/dev/null || true
  else
    if podman container exists "$name"; then
      podman rm --force "$name" >/dev/null
    fi
    cat >"$containerfile" <<'EOF'
FROM debian:bookworm-slim
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-server ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --shell /bin/bash tester \
 && mkdir -p /run/sshd /home/tester/.ssh \
 && chmod 700 /home/tester/.ssh \
 && chown -R tester:tester /home/tester
COPY authorized_keys /home/tester/.ssh/authorized_keys
RUN chmod 600 /home/tester/.ssh/authorized_keys && chown tester:tester /home/tester/.ssh/authorized_keys
CMD ["/usr/sbin/sshd", "-D", "-e", "-o", "PasswordAuthentication=no", "-o", "PermitRootLogin=no"]
EOF
    cp "$key_file.pub" "$cache_dir/authorized_keys"
    podman build --tag pas-ssh-test:local --file "$containerfile" "$cache_dir"
    if [[ "$mode" == "offline" ]]; then
      if ! podman network exists "$network_name"; then
        podman network create --internal "$network_name" >/dev/null
      fi
      podman run --detach --name "$name" --network "$network_name" --publish 127.0.0.1:2222:22 pas-ssh-test:local >/dev/null
    else
      podman run --detach --name "$name" --publish 127.0.0.1:2222:22 pas-ssh-test:local >/dev/null
    fi
    printf '%s\n' "$mode" >"$mode_file"
  fi

  for _ in {1..30}; do
    if ssh -F /dev/null \
      -o BatchMode=yes \
      -o ConnectTimeout=1 \
      -o StrictHostKeyChecking=accept-new \
      -o UserKnownHostsFile="$known_hosts_file" \
      -o IdentitiesOnly=yes \
      -i "$key_file" \
      -p 2222 tester@127.0.0.1 true 2>/dev/null; then
      echo "pas-ssh-test listo: tester@127.0.0.1:2222"
      return
    fi
    sleep 1
  done
  echo "El contenedor arrancó pero sshd no quedó disponible." >&2
  exit 1
}

down() {
  if podman container exists "$name"; then
    podman rm --force "$name" >/dev/null
  fi
  if podman network exists "$network_name"; then
    podman network rm "$network_name" >/dev/null
  fi
  rm -f "$mode_file"
  echo "pas-ssh-test detenido y eliminado."
}

case "${1:-}" in
  up) up "$@" ;;
  down) down ;;
  *) usage ;;
esac
