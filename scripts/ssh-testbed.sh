#!/usr/bin/env bash
set -euo pipefail

name="pas-ssh-test"
cache_dir="${XDG_CACHE_HOME:-$HOME/.cache}/pas-ssh-test"
key_file="$cache_dir/id_ed25519"
known_hosts_file="$cache_dir/known_hosts"
containerfile="$cache_dir/Containerfile"

usage() {
  echo "Uso: $0 up|down" >&2
  exit 2
}

up() {
  mkdir -p "$cache_dir"
  chmod 700 "$cache_dir"
  if [[ ! -f "$key_file" ]]; then
    ssh-keygen -q -t ed25519 -N '' -f "$key_file"
  fi
  chmod 600 "$key_file"
  chmod 644 "$key_file.pub"
  touch "$known_hosts_file"
  chmod 600 "$known_hosts_file"

  if podman container exists "$name"; then
    podman start "$name" >/dev/null || true
  else
    cat >"$containerfile" <<'EOF'
FROM debian:bookworm-slim
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-server ca-certificates \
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
    podman run --detach --name "$name" --publish 127.0.0.1:2222:22 pas-ssh-test:local >/dev/null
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
  echo "pas-ssh-test detenido y eliminado."
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  *) usage ;;
esac
