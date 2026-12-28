# A server for rehearse.sh: Ubuntu with systemd and a Docker engine of its own, as on a real
# host. Killing the container is a power failure; a new one is an empty server.
FROM ubuntu:24.04
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install --yes --no-install-recommends \
    ca-certificates dbus dnsmasq-base docker-compose-v2 docker.io iptables sudo systemd systemd-sysv \
  && rm -rf /var/lib/apt/lists/*
# Containers on the inner engine reach the storages by name through the outer network's DNS.
RUN printf '{"dns":["172.17.0.1"]}\n' > /etc/docker/daemon.json \
  && printf '%s\n' '[Unit]' 'After=docker.service' 'Requires=docker.service' '[Service]' \
    'ExecStart=/usr/sbin/dnsmasq --keep-in-foreground --no-resolv --server=127.0.0.11 --listen-address=172.17.0.1 --bind-interfaces' \
    'Restart=always' '[Install]' 'WantedBy=multi-user.target' > /etc/systemd/system/rehearsal-dns.service \
  && systemctl enable docker.service rehearsal-dns.service \
  && systemctl mask systemd-networkd-wait-online.service
CMD ["/lib/systemd/systemd"]
