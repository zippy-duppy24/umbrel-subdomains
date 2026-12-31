// Pure helpers: validation and Caddyfile generation. No I/O, so they can be tested.
export const RESERVED_PORTS = new Set([80, 443, 2000])
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

export function validate(input) {
  const errors = []
  const domain = String(input.domain ?? '').trim().toLowerCase().replace(/\.duckdns\.org$/, '')
  if (!LABEL.test(domain)) errors.push('DuckDNS name: use only letters, digits and hyphens.')
  const token = String(input.token ?? '').trim()
  if (token && !/^[a-f0-9-]{36}$/i.test(token)) errors.push('DuckDNS token: this does not look like a token.')
  const apps = []
  const names = new Set()
  const ports = new Set()
  if (!Array.isArray(input.apps)) errors.push('App list is missing.')
  for (const a of Array.isArray(input.apps) ? input.apps.slice(0, 200) : []) {
    const name = String(a?.name ?? '').trim().toLowerCase()
    const port = Number(a?.port)
    if (!LABEL.test(name)) { errors.push(`App name "${name.slice(0, 40)}" is not valid.`); continue }
    if (!Number.isInteger(port) || port < 1 || port > 65535) { errors.push(`${name}: port is not valid.`); continue }
    if (names.has(name)) { errors.push(`${name}: name is used twice.`); continue }
    if (ports.has(port)) { errors.push(`${name}: port ${port} is used twice.`); continue }
    names.add(name); ports.add(port); apps.push({name, port})
  }
  return {errors, value: {domain, token, apps}}
}

export function caddyfile({domain, apps}, {lanIp, upstream, dataDir, internalTls = false, adminSocket}) {
  const zone = `${domain}.duckdns.org`
  const tls = internalTls
    ? 'tls internal'
    : 'tls {\n\t\tdns duckdns {env.DUCKDNS_TOKEN}\n\t\tresolvers 1.1.1.1 9.9.9.9\n\t}'
  const out = [`{
	admin unix/${adminSocket}
	storage file_system ${dataDir}/caddy
	default_bind ${lanIp}
	auto_https disable_redirects
}

(cert) {
	${tls}
}

http://*.${zone} {
	redir https://{host}{uri} 308
}

*.${zone} {
	import cert`]
  for (const a of apps) out.push(`	@${a.name} host ${a.name}.${zone}
	handle @${a.name} {
		reverse_proxy ${upstream}:${a.port}
	}`)
  out.push(`	handle {
		respond "No app is set up for this name." 404
	}
}

# Umbrel's own login page lives on port 2000 of whatever host name is used.
*.${zone}:2000 {
	import cert
	reverse_proxy ${upstream}:2000
}`)
  // After login umbrelOS posts back to the app's own port. Accept only that
  // request there, then send the browser to the address without a port.
  for (const a of apps) {
    if (RESERVED_PORTS.has(a.port)) continue
    out.push(`
*.${zone}:${a.port} {
	import cert
	@handoff {
		host ${a.name}.${zone}
		path /umbrel_/api/v1/auth/handoff
	}
	handle @handoff {
		reverse_proxy ${upstream}:${a.port} {
			header_down Location ^/(.*)$ https://${a.name}.${zone}/$1
		}
	}
	handle {
		redir https://{host}{uri} 308
	}
}`)
  }
  return out.join('\n') + '\n'
}
