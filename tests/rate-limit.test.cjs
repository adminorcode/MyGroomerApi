const { test } = require('node:test')
const assert = require('node:assert/strict')
process.env.NODE_ENV = 'test'
process.env.LOCAL_TEST_MODE = 'false'
const express = require('express')
const { clientIp, rateLimitKey, generalMax } = require('../dist/config/rateLimit.config')

const fakeReq = (ip, headers = {}) => ({ ip, headers, socket: {} })

test('without the header setting, the key is the proxy-resolved req.ip', () => {
    delete process.env.RATE_LIMIT_CLIENT_IP_HEADER
    const req = fakeReq('172.18.0.5', { 'cf-connecting-ip': '203.0.113.9' })
    assert.equal(clientIp(req), '172.18.0.5')
})

test('behind Cloudflare Tunnel, each client gets its own key', () => {
    process.env.RATE_LIMIT_CLIENT_IP_HEADER = 'CF-Connecting-IP'
    const a = fakeReq('172.18.0.5', { 'cf-connecting-ip': '203.0.113.9' })
    const b = fakeReq('172.18.0.5', { 'cf-connecting-ip': '198.51.100.7' })
    assert.equal(clientIp(a), '203.0.113.9')
    assert.notEqual(rateLimitKey(a), rateLimitKey(b))
    assert.equal(clientIp(fakeReq('172.18.0.5')), '172.18.0.5', 'falls back to req.ip without the header')
    delete process.env.RATE_LIMIT_CLIENT_IP_HEADER
})

test('IPv6 clients in the same /56 share a key', () => {
    process.env.RATE_LIMIT_CLIENT_IP_HEADER = 'cf-connecting-ip'
    const a = fakeReq('172.18.0.5', { 'cf-connecting-ip': '2001:db8:0:1::1' })
    const b = fakeReq('172.18.0.5', { 'cf-connecting-ip': '2001:db8:0:2::2' })
    assert.equal(rateLimitKey(a), rateLimitKey(b))
    delete process.env.RATE_LIMIT_CLIENT_IP_HEADER
})

test('general max defaults to 1000 and accepts a positive integer override', () => {
    delete process.env.RATE_LIMIT_GENERAL_MAX
    assert.equal(generalMax(), 1000)
    process.env.RATE_LIMIT_GENERAL_MAX = '500'
    assert.equal(generalMax(), 500)
    process.env.RATE_LIMIT_GENERAL_MAX = 'abc'
    assert.equal(generalMax(), 1000)
    delete process.env.RATE_LIMIT_GENERAL_MAX
})

test('one client hitting the limit does not block another behind the same proxy', async () => {
    process.env.RATE_LIMIT_CLIENT_IP_HEADER = 'cf-connecting-ip'
    process.env.RATE_LIMIT_GENERAL_MAX = '2'
    const { generalLimiter } = require('../dist/config/rateLimit.config')
    const app = express()
    app.set('trust proxy', 1)
    app.use(generalLimiter)
    app.get('/x', (_req, res) => res.send('ok'))
    const server = app.listen(0)
    const url = `http://127.0.0.1:${server.address().port}/x`
    const hit = (ip) => fetch(url, { headers: { 'cf-connecting-ip': ip } }).then(r => r.status)
    try {
        assert.deepEqual([await hit('203.0.113.9'), await hit('203.0.113.9'), await hit('203.0.113.9')], [200, 200, 429])
        assert.equal(await hit('198.51.100.7'), 200)
    } finally {
        server.close()
        delete process.env.RATE_LIMIT_CLIENT_IP_HEADER
        delete process.env.RATE_LIMIT_GENERAL_MAX
    }
})
