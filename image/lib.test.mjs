import test from 'node:test'
import assert from 'node:assert/strict'
import {validate, caddyfile} from './lib.mjs'
const opts = {lanIp: '192.168.178.12', upstream: '10.21.0.1', dataDir: '/data', adminSocket: '/tmp/c.sock'}
test('accepts good input and strips the suffix', () => {
  const {errors, value} = validate({domain: 'Dino-Home.duckdns.org', apps: [{name: 'immich', port: '2283'}]})
  assert.deepEqual(errors, []); assert.equal(value.domain, 'dino-home'); assert.equal(value.apps[0].port, 2283)
})
test('rejects config injection, bad ports and duplicates', () => {
  for (const apps of [[{name: 'a {\n', port: 1}], [{name: 'a', port: 70000}], [{name: 'a', port: 1}, {name: 'a', port: 2}], [{name: 'a', port: 1}, {name: 'b', port: 1}]])
    assert.ok(validate({domain: 'x', apps}).errors.length)
  assert.ok(validate({domain: 'x }', apps: []}).errors.length)
  assert.ok(validate({domain: 'x', token: 'bad token', apps: []}).errors.length)
})
test('never writes the token into the Caddyfile and skips reserved ports', () => {
  const c = caddyfile({domain: 'd', token: 'SECRET', apps: [{name: 'umbrel', port: 80}, {name: 'immich', port: 2283}]}, opts)
  assert.ok(!c.includes('SECRET')); assert.ok(c.includes('*.d.duckdns.org:2283 {')); assert.ok(!c.includes('*.d.duckdns.org:80 {'))
})
