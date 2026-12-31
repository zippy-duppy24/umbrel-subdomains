import test from 'node:test'
import assert from 'node:assert/strict'
import {validate, caddyfile, parseManifest, mergeApps} from './lib.mjs'
const opts = {lanIp: '192.168.178.12', upstream: '10.21.0.1', dataDir: '/data', adminSocket: '/tmp/c.sock'}
test('accepts good input and strips the suffix', () => {
  const {errors, value} = validate({domain: 'My-Home.duckdns.org', apps: [{name: 'immich', port: '2283'}]})
  assert.deepEqual(errors, []); assert.equal(value.domain, 'my-home'); assert.equal(value.apps[0].port, 2283)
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
test('reads name and port from a manifest', () => {
  assert.deepEqual(parseManifest('store-my-app', 'id: x\nname: "My App!"\nport: 1234 # web\ndescription: >-\n  port: 9\n'), {id: 'store-my-app', name: 'my-app', port: 1234})
  assert.equal(parseManifest('a', "name: 'Paperless-AI'\r\nport: 5\r\n").name, 'paperless-ai')
  assert.equal(parseManifest('a', 'name: 日本\nport: 5').name, 'a')
  assert.equal(parseManifest('a', 'name: x'), undefined)
  assert.equal(parseManifest('../a', 'port: 5'), undefined)
})
test('merges detected apps, changes and manual entries', () => {
  const found = [{id: 'a', name: 'x', port: 1}, {id: 's-x', name: 'x', port: 2}, {id: 'c', name: 'c', port: 3}, {id: 'd', name: 'd', port: 4}]
  assert.deepEqual(mergeApps(found, {c: {hidden: true}, d: {name: 'x'}}, [{name: 'm', port: 9}]),
    [{name: 'a', port: 1}, {name: 'm', port: 9}, {name: 's-x', port: 2}, {name: 'x', port: 4}])
})
