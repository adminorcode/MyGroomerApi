// 084: logs estruturados (AC-09) e liga/desliga do OpenTelemetry (AC-10, AC-12), sobre dist/.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const dist = path.resolve(__dirname, '..', 'dist')
const loggerPath = path.join(dist, 'config', 'logger.config.js')
const morganPath = path.join(dist, 'shared', 'http', 'morgan.middleware.js')
const instrumentationPath = path.join(dist, 'observability', 'instrumentation.js')

const baseEnv = () => {
    const env = { ...process.env, NODE_ENV: 'production' }
    for (const key of Object.keys(env)) {
        if (key.startsWith('OTEL_') || key === 'LOG_LEVEL' || key === 'DEPLOY_ENV') delete env[key]
    }
    return env
}

// Roda o script num processo novo (o logger lê o ambiente ao carregar) e num diretório
// temporário vazio, para conferir que nada é gravado em logs/.
const runChild = (script, { env = {}, args = [] } = {}) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-test-'))
    try {
        const result = spawnSync(process.execPath, [...args, '-e', script], {
            cwd,
            env: { ...baseEnv(), ...env },
            encoding: 'utf8',
            timeout: 30_000,
        })
        assert.equal(result.status, 0, `child failed: ${result.stderr}`)
        const lines = result.stdout.split('\n').filter(Boolean).map(line => JSON.parse(line))
        return { lines, logsDirCreated: fs.existsSync(path.join(cwd, 'logs')), stderr: result.stderr }
    } finally {
        fs.rmSync(cwd, { recursive: true, force: true })
    }
}

// App mínimo com o middleware real: uma rota de auth com query string e o /health.
const accessScript = `
const express = require(${JSON.stringify(require.resolve('express'))})
const { morganMiddleware } = require(${JSON.stringify(morganPath)})
const app = express()
app.use(morganMiddleware)
app.get('/health', (_req, res) => res.send('Ok'))
const router = express.Router()
router.get('/google/callback', (_req, res) => res.json({ ok: true }))
app.use('/api/v1/auth', router)
const server = app.listen(0, '127.0.0.1', async () => {
    const base = 'http://127.0.0.1:' + server.address().port
    await fetch(base + '/health')
    await fetch(base + '/api/v1/auth/google/callback?code=abc&state=xyz', { headers: { 'user-agent': 'obs-test', 'cf-connecting-ip': '203.0.113.7' } })
    // Sem process.exit: no Windows ele derruba o libuv com sockets do fetch ainda fechando.
    setTimeout(() => { server.closeAllConnections(); server.close() }, 100)
})
`

// Rotas com índice, parâmetro e erro: o `route` sai completo mesmo quando a resposta
// passa pelo tratador de erros (lá o Express já restaurou `req.baseUrl`).
const routesScript = `
const express = require(${JSON.stringify(require.resolve('express'))})
const { morganMiddleware } = require(${JSON.stringify(morganPath)})
const app = express()
app.use(morganMiddleware)
const auth = express.Router()
auth.post('/login', async () => { throw new Error('invalid') })
const services = express.Router()
services.get('/', (_req, res) => res.json([]))
const bookings = express.Router()
bookings.get('/:id', (_req, res) => res.status(404).json({}))
const v1 = express.Router()
v1.use('/auth', auth)
v1.use('/services', services)
v1.use('/bookings', bookings)
app.use('/api/v1', v1)
app.use((_err, _req, res, _next) => res.status(401).json({}))
const server = app.listen(0, '127.0.0.1', async () => {
    const base = 'http://127.0.0.1:' + server.address().port
    await fetch(base + '/api/v1/auth/login', { method: 'POST' })
    await fetch(base + '/api/v1/services')
    await fetch(base + '/api/v1/services/')
    await fetch(base + '/api/v1/bookings/123')
    await fetch(base + '/nope')
    // Sem process.exit: no Windows ele derruba o libuv com sockets do fetch ainda fechando.
    setTimeout(() => { server.closeAllConnections(); server.close() }, 100)
})
`

test('access log route is the full pattern, also on errors and index routes', () => {
    const { lines } = runChild(routesScript)
    const access = lines.filter(line => line.message === 'http_request')
    assert.deepEqual(
        access.map(entry => [entry.path, entry.status, entry.route]),
        [
            ['/api/v1/auth/login', 401, '/api/v1/auth/login'],
            ['/api/v1/services', 200, '/api/v1/services'],
            ['/api/v1/services/', 200, '/api/v1/services'],
            ['/api/v1/bookings/123', 404, '/api/v1/bookings/:id'],
            ['/nope', 404, undefined],
        ],
    )
})

test('production logger writes JSON to stdout with service and env, without logs/', () => {
    const { lines, logsDirCreated } = runChild(`
        const { logger } = require(${JSON.stringify(loggerPath)})
        logger.info('hello', { extra: 1 })
        logger.http('access')
        logger.debug('hidden')
    `, { env: { DEPLOY_ENV: 'homolog' } })
    assert.equal(logsDirCreated, false)
    assert.equal(lines.length, 2, 'info and http lines; debug stays below the default level')
    const [info, http] = lines
    assert.equal(info.message, 'hello')
    assert.equal(info.level, 'info')
    assert.equal(info.service, 'tiodepet-api')
    assert.equal(info.env, 'homolog')
    assert.equal(info.extra, 1)
    assert.ok(!Number.isNaN(Date.parse(info.timestamp)))
    assert.equal(http.level, 'http')
})

test('error handler logs client errors (4xx) as warn without stack and server errors as error', () => {
    const errorHandlerPath = path.join(dist, 'shared', 'http', 'error-handler.js')
    const errorsPath = path.join(dist, 'shared', 'errors.js')
    const { lines } = runChild(`
        const { errorHandler } = require(${JSON.stringify(errorHandlerPath)})
        const { AppError } = require(${JSON.stringify(errorsPath)})
        const res = { status(code) { this.code = code; return this }, json() { return this } }
        const parseError = Object.assign(new Error('Unexpected token'), { type: 'entity.parse.failed' })
        for (const err of [new AppError('Token inválido', 401), new AppError('Não encontrado', 404), parseError,
                           new AppError('Falhou', 500), new Error('boom')]) {
            errorHandler(err, {}, res, () => {})
        }
    `)
    assert.deepEqual(lines.map(l => [l.level, l.status ?? null, 'stack' in l]), [
        ['warn', 401, false],
        ['warn', 404, false],
        ['warn', 400, false],
        ['error', null, true],
        ['error', null, true],
    ])
})

test('logger honors OTEL_SERVICE_NAME, NODE_ENV fallback and LOG_LEVEL', () => {
    const { lines } = runChild(`
        const { logger } = require(${JSON.stringify(loggerPath)})
        logger.http('dropped')
        logger.warn('kept')
    `, { env: { OTEL_SERVICE_NAME: 'custom-api', LOG_LEVEL: 'warn' } })
    assert.equal(lines.length, 1)
    assert.equal(lines[0].service, 'custom-api')
    assert.equal(lines[0].env, 'production')
})

test('access log is structured, hides the query string and skips /health', () => {
    const { lines } = runChild(accessScript, { env: { RATE_LIMIT_CLIENT_IP_HEADER: 'cf-connecting-ip' } })
    const access = lines.filter(line => line.message === 'http_request')
    assert.equal(access.length, 1, 'only the callback request is logged; /health is skipped')
    const [entry] = access
    const raw = JSON.stringify(entry)
    assert.ok(!raw.includes('code=abc'), 'query string must not leak')
    assert.ok(!raw.includes('xyz'))
    assert.equal(entry.level, 'http')
    assert.equal(entry.method, 'GET')
    assert.equal(entry.path, '/api/v1/auth/google/callback')
    assert.equal(entry.route, '/api/v1/auth/google/callback')
    assert.equal(entry.status, 200)
    assert.equal(typeof entry.duration_ms, 'number')
    assert.equal(typeof entry.content_length, 'number')
    assert.equal(entry.user_agent, 'obs-test')
    assert.equal(entry.client_ip, '203.0.113.7', 'same client IP rule as the rate limit')
    assert.equal(entry.service, 'tiodepet-api')
    assert.equal(entry.trace_id, undefined, 'no trace fields without OpenTelemetry')
})

test('startObservability does not start the SDK without OTEL_EXPORTER_OTLP_ENDPOINT', () => {
    const saved = process.env.OTEL_EXPORTER_OTLP_ENDPOINT
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT
    try {
        const listenersBefore = process.listenerCount('SIGTERM')
        const { startObservability, isObservabilityEnabled } = require(instrumentationPath)
        assert.equal(startObservability({}), false)
        assert.equal(startObservability({ OTEL_EXPORTER_OTLP_ENDPOINT: '   ' }), false)
        assert.equal(isObservabilityEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://alloy:4318' }), true)
        assert.equal(process.listenerCount('SIGTERM'), listenersBefore, 'no shutdown hook when disabled')
        const loadedSdk = Object.keys(require.cache).filter(file => /[\\/]@opentelemetry[\\/]sdk-node[\\/]/.test(file))
        assert.deepEqual(loadedSdk, [], 'the SDK packages are not even loaded when disabled')
    } finally {
        if (saved !== undefined) process.env.OTEL_EXPORTER_OTLP_ENDPOINT = saved
    }
})

test('with an endpoint the SDK starts and access logs carry trace_id/span_id', () => {
    // Porta fechada: a exportação falha em silêncio, sem afetar a requisição.
    const { lines } = runChild(accessScript, {
        args: ['--require', instrumentationPath],
        env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9' },
    })
    const access = lines.filter(line => line.message === 'http_request')
    assert.equal(access.length, 1)
    assert.match(access[0].trace_id, /^[0-9a-f]{32}$/)
    assert.match(access[0].span_id, /^[0-9a-f]{16}$/)
    assert.ok(!JSON.stringify(access[0]).includes('code=abc'))
})

test('an unknown LOG_LEVEL falls back to the default instead of silencing logs', () => {
    const { lines } = runChild(`
        const { logger } = require(${JSON.stringify(loggerPath)})
        logger.error('still visible')
        logger.http('access')
    `, { env: { LOG_LEVEL: 'trace' } })
    assert.deepEqual(lines.map(line => line.message), ['Invalid LOG_LEVEL, using default', 'still visible', 'access'])
    assert.equal(lines[0].level, 'warn')
})

test('LOG_LEVEL is case-insensitive', () => {
    const { lines } = runChild(`
        const { logger } = require(${JSON.stringify(loggerPath)})
        logger.info('dropped')
        logger.warn('kept')
    `, { env: { LOG_LEVEL: 'WARN' } })
    assert.deepEqual(lines.map(line => line.message), ['kept'])
})

// Receptor OTLP mínimo: guarda os corpos protobuf. Strings ficam em UTF-8 cru no protobuf,
// então dá para procurar valores sem decodificar.
test('exported spans carry no query string values (incoming, axios/http and fetch)', async () => {
    const bodies = []
    const receiver = http.createServer((req, res) => {
        const chunks = []
        req.on('data', chunk => chunks.push(chunk))
        req.on('end', () => {
            if (req.url === '/v1/traces') bodies.push(Buffer.concat(chunks))
            res.writeHead(200, { 'content-type': 'application/x-protobuf' })
            res.end()
        })
    })
    await new Promise(resolve => receiver.listen(0, '127.0.0.1', resolve))
    const endpoint = `http://127.0.0.1:${receiver.address().port}`
    const script = `
const express = require(${JSON.stringify(require.resolve('express'))})
const http = require('node:http')
const { stopObservability } = require(${JSON.stringify(instrumentationPath)})
const app = express()
app.get('/api/v1/auth/google/callback', (_req, res) => res.json({ ok: true }))
app.get('/geo', (_req, res) => res.json({ ok: true }))
const server = app.listen(0, '127.0.0.1', async () => {
    const base = 'http://127.0.0.1:' + server.address().port
    await fetch(base + '/api/v1/auth/google/callback?code=secretcode1&state=secretstate2')
    await fetch(base + '/geo?apiKey=secretkey3&text=Rua%20Secreta%204')
    await new Promise(resolve => http.get(base + '/geo?token=secrettoken5', res => { res.resume(); res.on('end', resolve) }))
    server.closeAllConnections()
    server.close()
    await stopObservability()
})
`
    // Script em arquivo, não em `-e`: o resource do processo exporta process.command_args.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-otlp-'))
    const scriptPath = path.join(dir, 'app.cjs')
    fs.writeFileSync(scriptPath, script)
    try {
        const child = spawn(process.execPath, ['--require', instrumentationPath, scriptPath], {
            env: { ...baseEnv(), OTEL_EXPORTER_OTLP_ENDPOINT: endpoint },
            stdio: ['ignore', 'ignore', 'pipe'],
        })
        let stderr = ''
        child.stderr.on('data', chunk => { stderr += chunk })
        const code = await new Promise(resolve => child.on('exit', resolve))
        assert.equal(code, 0, stderr)
        const all = Buffer.concat(bodies).toString('latin1')
        assert.ok(all.includes('/api/v1/auth/google/callback'), 'trace was exported')
        assert.ok(all.includes('REDACTED'), 'query attributes are replaced')
        for (const secret of ['secretcode1', 'secretstate2', 'secretkey3', 'Secreta', 'secrettoken5']) {
            assert.ok(!all.includes(secret), `${secret} must not be exported`)
        }
    } finally {
        receiver.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
