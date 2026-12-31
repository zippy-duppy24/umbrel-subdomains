FROM caddy:2-builder AS caddy
RUN xcaddy build v2.11.9 --with github.com/caddy-dns/duckdns@v0.5.0

FROM tailscale/tailscale:stable AS tailscale

FROM node:24-alpine
RUN apk add --no-cache ca-certificates
COPY --from=caddy /usr/bin/caddy /usr/local/bin/caddy
COPY --from=tailscale /usr/local/bin/tailscale /usr/local/bin/tailscaled /usr/local/bin/
LABEL org.opencontainers.image.source=https://github.com/zippy-duppy24/umbrel-subdomains
WORKDIR /app
RUN mkdir -p /data && chown 1000:1000 /data
COPY lib.mjs server.mjs index.html presets.json ./
USER 1000:1000
CMD ["node", "server.mjs"]
