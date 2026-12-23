#!/usr/bin/env bash
# Server firewall, loaded at boot by applyos-firewall.service (installed by setup-server.sh). Run as root.
# Plain iptables, not ufw: Oracle warns that ufw on its Ubuntu images can leave the instance unable to boot.
#   - incoming: only Tailscale and SSH (22/tcp)
#   - containers on Oracle: no cloud metadata (169.254.169.254) except DNS, which Oracle serves from that same address
#   - containers on Azure: nothing at all to 169.254.169.254, and only DNS to 168.63.129.16 (Azure DNS + WireServer)
#   - the host itself keeps full access to both (the Azure agent needs WireServer): only traffic from Docker bridges is cut
#   - nothing from the public interface is ever forwarded to a published container port
# Settings in /etc/applyos-firewall.conf: ALLOW_SSH=0 closes public SSH; WAN_IF is the public interface;
# PROVIDER is azure or oracle.
set -euo pipefail

ALLOW_SSH=1
WAN_IF=""
PROVIDER=oracle
CONF=/etc/applyos-firewall.conf
# shellcheck source=/dev/null
if [ -f "$CONF" ]; then . "$CONF"; fi

# Creates the chain or empties it, so running again never duplicates rules.
fresh_chain() { iptables -w -N "$1" 2>/dev/null || iptables -w -F "$1"; }
jump_first() {
  while iptables -w -D "$1" -j "$2" 2>/dev/null; do :; done
  iptables -w -I "$1" 1 -j "$2"
}

fresh_chain APPLYOS-IN
iptables -w -A APPLYOS-IN -i lo -j ACCEPT
iptables -w -A APPLYOS-IN -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables -w -A APPLYOS-IN -i tailscale0 -j ACCEPT
iptables -w -A APPLYOS-IN -p icmp -j ACCEPT
iptables -w -A APPLYOS-IN -p udp --dport 68 -j ACCEPT    # DHCP
iptables -w -A APPLYOS-IN -p udp --dport 41641 -j ACCEPT # Tailscale direct connections (only reachable if the VCN allows it)
if [ "$ALLOW_SSH" = "1" ]; then iptables -w -A APPLYOS-IN -p tcp --dport 22 -j ACCEPT; fi
iptables -w -A APPLYOS-IN -j DROP
jump_first INPUT APPLYOS-IN

# Docker evaluates DOCKER-USER before its own rules and never empties it. Created here if Docker has not started yet.
iptables -w -N DOCKER-USER 2>/dev/null || true
fresh_chain APPLYOS-FWD
# Lets containers reach only DNS on this address.
dns_only() {
  iptables -w -A APPLYOS-FWD -i "$1" -d "$2" -p udp --dport 53 -j RETURN
  iptables -w -A APPLYOS-FWD -i "$1" -d "$2" -p tcp --dport 53 -j RETURN
  iptables -w -A APPLYOS-FWD -i "$1" -d "$2" -j DROP
}
for bridge in docker0 br-+; do
  if [ "$PROVIDER" = "azure" ]; then
    iptables -w -A APPLYOS-FWD -i "$bridge" -d 169.254.169.254/32 -j DROP
    dns_only "$bridge" 168.63.129.16/32
  else
    dns_only "$bridge" 169.254.169.254/32
  fi
done
if [ -n "$WAN_IF" ]; then iptables -w -A APPLYOS-FWD -i "$WAN_IF" -m conntrack --ctstate NEW -j DROP; fi
jump_first DOCKER-USER APPLYOS-FWD

# These VMs have no public IPv6 unless you add it; refuse everything new if you do.
if command -v ip6tables >/dev/null; then
  ip6tables -w -N APPLYOS-IN 2>/dev/null || ip6tables -w -F APPLYOS-IN
  ip6tables -w -A APPLYOS-IN -i lo -j ACCEPT
  ip6tables -w -A APPLYOS-IN -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  ip6tables -w -A APPLYOS-IN -i tailscale0 -j ACCEPT
  ip6tables -w -A APPLYOS-IN -p ipv6-icmp -j ACCEPT
  ip6tables -w -A APPLYOS-IN -p udp --dport 546 -j ACCEPT # DHCPv6
  ip6tables -w -A APPLYOS-IN -j DROP
  while ip6tables -w -D INPUT -j APPLYOS-IN 2>/dev/null; do :; done
  ip6tables -w -I INPUT 1 -j APPLYOS-IN
fi
