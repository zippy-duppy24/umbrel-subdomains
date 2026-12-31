# Subdomains for umbrelOS

Caddy with a wildcard certificate (DuckDNS) and a small Tailscale client. It forwards
`https://<app>.<name>.duckdns.org` to the app's normal Umbrel port, so Umbrel's login still applies.

- The proxy uses its own LAN address through a macvlan network. Set `LAN_IP`, `ipv4_address`, `parent`,
  `subnet` and `gateway` in `dino-subdomains/docker-compose.yml` to match your network.
- `parent` must not be a port of the `umbrel-lan` bridge, which umbrelOS creates for bridged virtual machines.
- The address must be unused and outside the router's DHCP range.
- The DuckDNS token is stored in the app's data folder, never in this repository.
- Undo: uninstall the app and remove the `umbrel-subdomains` device in Tailscale.

Tests: `node --test image/lib.test.mjs` and `python3 test/local.py` (needs Caddy and running Umbrel apps).
