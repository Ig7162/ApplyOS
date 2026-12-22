# Egress proxy for runner browsers. Same distro and squid version line as the one the rules were tested with.
FROM ubuntu:24.04

RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends squid \
 && rm -rf /var/lib/apt/lists/*

COPY squid.conf /etc/squid/squid.conf
COPY healthcheck.sh /usr/local/bin/egress-healthcheck
RUN chmod 0755 /usr/local/bin/egress-healthcheck

EXPOSE 3128
# Squid starts as root only to drop to its own unprivileged user.
ENTRYPOINT ["squid", "-N", "-f", "/etc/squid/squid.conf"]
