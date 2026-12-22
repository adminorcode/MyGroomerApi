// Ticket 068 (épico 060): métricas do beta e registro das buscas do tutor.
// Roda num banco descartável criado no PostgreSQL local, com a API montada em processo
// numa porta efêmera. Não toca em mygroomer_dev nem na API do usuário em :3000.
require('dotenv').config({ quiet: true })
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID, randomBytes } = require('node:crypto')
const { readdirSync, readFileSync } = require('node:fs')
const path = require('node:path')
const { Pool } = require('pg')

const migrationsDir = path.resolve(__dirname, '../migrations')
const target = '031_search_log.sql'
const scratchName = `mygroomer_m068_${randomBytes(4).toString('hex')}`

// Semana escolhida W = 30/11/2026 (segunda) e anterior P = 23/11/2026. Horários em America/Sao_Paulo (-03:00).
const WEEK = '2026-11-30'
const PREVIOUS = '2026-11-23'

const ids = {
    tutor: randomUUID(), admin: randomUUID(),
    userA: randomUUID(), userB: randomUUID(), userC: randomUUID(), userD: randomUUID(), userE: randomUUID(),
    providerA: randomUUID(), providerB: randomUUID(), providerC: randomUUID(), providerD: randomUUID(), providerE: randomUUID(),
    category: randomUUID(), service: randomUUID(), otherService: randomUUID(),
    offerA: randomUUID(), offerB: randomUUID(), offerC: randomUUID(), offerD: randomUUID(), offerE: randomUUID(),
}

let adminPool
let pool
let server
let base
let originalUrl
const tokens = {}

const request = async (route, token) => {
    const response = await fetch(base + route, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: AbortSignal.timeout(15000),
    })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : {} }
}

const applyMigration = async name => {
    const client = await pool.connect()
    try {
        await client.query(readFileSync(path.join(migrationsDir, name), 'utf8'))
    } finally {
        await client.query('RESET search_path').catch(() => {})
        client.release()
    }
}

/** Segunda-feira da semana atual em America/Sao_Paulo, calculada fora do banco para conferir a API. */
const currentMonday = () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())
    const [year, month, day] = today.split('-').map(Number)
    const date = new Date(Date.UTC(year, month - 1, day))
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
    return date.toISOString().slice(0, 10)
}

const addDays = (iso, days) => {
    const date = new Date(`${iso}T00:00:00Z`)
    date.setUTCDate(date.getUTCDate() + days)
    return date.toISOString().slice(0, 10)
}

before(async () => {
    assert.equal(process.env.LOCAL_TEST_MODE, 'true', 'Teste exige o ambiente local configurado')
    originalUrl = process.env.DATABASE_URL
    const url = new URL(originalUrl)
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Recusando banco não local')
    assert.ok(['/mygroomer_dev', '/mygroomer_e2e'].includes(url.pathname), 'Recusando banco fora do ambiente local')
    adminPool = new Pool({ connectionString: originalUrl })
    await adminPool.query(`CREATE DATABASE ${scratchName}`)
    url.pathname = `/${scratchName}`
    pool = new Pool({ connectionString: url.toString() })

    const files = readdirSync(migrationsDir).filter(name => /^\d+.*\.sql$/.test(name)).sort()
    assert.ok(files.includes(target))
    for (const name of files) await applyMigration(name)

    const users = [
        [ids.tutor, 'Tutora', 'customer'], [ids.admin, 'Equipe', 'admin'],
        [ids.userA, 'Prof A', 'provider'], [ids.userB, 'Prof B', 'provider'], [ids.userC, 'Prof C', 'provider'],
        [ids.userD, 'Prof D', 'provider'], [ids.userE, 'Prof E', 'provider'],
    ]
    for (const [id, name, role] of users) {
        await pool.query(
            "INSERT INTO users(id, name, email, password, role, email_verified_at) VALUES ($1,$2,$3,'x',$4,NOW())",
            [id, name, `${role}-${id}@mygroomer.test`, role],
        )
    }
    // A atende em Porto Alegre (raio 8 km) e é quem aparece na busca com resultado.
    // 076: só profissional aprovado pela equipe aparece na busca.
    await pool.query(
        `INSERT INTO providers(id, user_id, is_verified, travel_gap_minutes, manual_fit, base_latitude, base_longitude, radius_km)
         VALUES ($1,$2,true,30,false,-30.0277,-51.2287,8)`, [ids.providerA, ids.userA],
    )
    for (const [provider, user] of [[ids.providerB, ids.userB], [ids.providerC, ids.userC], [ids.providerD, ids.userD], [ids.providerE, ids.userE]]) {
        await pool.query('INSERT INTO providers(id, user_id, travel_gap_minutes, manual_fit) VALUES ($1,$2,30,false)', [provider, user])
    }
    await pool.query("INSERT INTO categories(id, name) VALUES ($1, 'Higiene')", [ids.category])
    await pool.query("INSERT INTO services(id, name, category_id) VALUES ($1, 'Banho', $3), ($2, 'Tosa', $3)", [ids.service, ids.otherService, ids.category])
    // Serviço ativo: A, B, D, E. C só tem serviço inativo.
    const offers = [
        [ids.offerA, ids.providerA, true], [ids.offerB, ids.providerB, true], [ids.offerC, ids.providerC, false],
        [ids.offerD, ids.providerD, true], [ids.offerE, ids.providerE, true],
    ]
    for (const [offer, provider, active] of offers) {
        await pool.query(
            'INSERT INTO provider_services(id, provider_id, service_id, price, is_active) VALUES ($1,$2,$3,80,$4)',
            [offer, provider, ids.service, active],
        )
    }
    // Dia aberto na rotina: A, C, E. B e D sem rotina.
    for (const provider of [ids.providerA, ids.providerC, ids.providerE]) {
        await pool.query('INSERT INTO provider_weekdays(provider_id, weekday, start_minute, end_minute) VALUES ($1, 1, 480, 1080)', [provider])
    }
    // Envio do cadastro (primeiro pedido de validação). D nunca enviou.
    const submissions = [
        [ids.providerA, '2026-11-20T12:00:00-03:00'],
        [ids.providerB, '2026-11-25T12:00:00-03:00'],
        [ids.providerC, '2026-11-30T12:00:00-03:00'],
    ]
    for (const [provider, at] of submissions) {
        await pool.query(
            "INSERT INTO provider_verification_requests(provider_id, status, submitted_at, decided_at) VALUES ($1,'approved',$2,$2)",
            [provider, at],
        )
    }
    // Pedidos: [oferta, criado em, status, recusado pelo profissional].
    const bookings = [
        // P (23–29/11)
        [ids.offerA, '2026-11-24T12:00:00-03:00', 'cancelled', true], // primeiro pedido de A: 4 dias após o envio
        [ids.offerA, '2026-11-29T23:30:00-03:00', 'cancelled', false], // cancelado pelo tutor: não respondido
        // W (30/11–06/12)
        [ids.offerA, '2026-11-30T00:30:00-03:00', 'confirmed', false],
        [ids.offerB, '2026-12-01T12:00:00-03:00', 'confirmed', false], // primeiro de B: 6 dias
        [ids.offerC, '2026-12-03T00:00:00-03:00', 'cancelled', true], // primeiro de C: 2,5 dias
        [ids.offerD, '2026-12-04T10:00:00-03:00', 'pending_confirmation', false], // primeiro de D, sem envio
        [ids.offerA, '2026-12-06T23:59:00-03:00', 'completed', false],
        // semana seguinte: fora de W
        [ids.offerA, '2026-12-07T00:10:00-03:00', 'pending_confirmation', false],
    ]
    let minute = 0
    for (const [offer, createdAt, status, rejected] of bookings) {
        minute += 1
        await pool.query(
            `INSERT INTO bookings(customer_id, provider_service_id, scheduled_at, booking_status, created_at, updated_at, provider_rejected_at)
             VALUES ($1,$2,$3,$4,$5,$5,$6)`,
            [ids.tutor, offer, `2027-01-10T10:${String(minute).padStart(2, '0')}:00-03:00`, status, createdAt, rejected ? createdAt : null],
        )
    }
    // Registro de buscas: a migration 031 foi aplicada em 25/11 (meio de P), como o migrate.ts grava.
    await pool.query('CREATE TABLE schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())')
    await pool.query("INSERT INTO schema_migrations(name, checksum, applied_at) VALUES ($1, 'x', '2026-11-25T10:00:00-03:00')", [target])
    const logs = [
        ['2026-11-30', 'neighborhood', 'Moinhos de Vento', 'Porto Alegre', false],
        ['2026-12-02', 'neighborhood', 'Moinhos de Vento', 'Porto Alegre', false],
        ['2026-12-06', 'neighborhood', 'Moinhos de Vento', 'Porto Alegre', false],
        ['2026-12-03', 'city', 'Canoas', 'Canoas', false],
        ['2026-12-01', 'neighborhood', 'Centro Histórico', 'Porto Alegre', true],
        ['2026-12-05', 'neighborhood', 'Centro Histórico', 'Porto Alegre', true],
        ['2026-11-27', 'neighborhood', 'Petrópolis', 'Porto Alegre', false],
        ['2026-12-07', 'neighborhood', 'Moinhos de Vento', 'Porto Alegre', false], // semana seguinte
    ]
    for (const [day, kind, area, city, hasResult] of logs) {
        await pool.query(
            'INSERT INTO search_log(searched_on, area_kind, area, city, has_result) VALUES ($1,$2,$3,$4,$5)',
            [day, kind, area, city, hasResult],
        )
    }

    const scratchUrl = new URL(originalUrl)
    scratchUrl.pathname = `/${scratchName}`
    process.env.DATABASE_URL = scratchUrl.toString()
    const db = require('../dist/config/database.config')
    await db.connectDB()
    const { createApp } = require('../dist/app')
    const { generateJwtToken } = require('../dist/shared/auth/jwt')
    server = await new Promise(resolve => {
        const listening = createApp().listen(0, '127.0.0.1', () => resolve(listening))
    })
    base = `http://127.0.0.1:${server.address().port}/api/v1`
    tokens.tutor = generateJwtToken({ id: ids.tutor, role: 'customer' })
    tokens.provider = generateJwtToken({ id: ids.userA, role: 'provider' })
    tokens.admin = generateJwtToken({ id: ids.admin, role: 'admin' })
})

after(async () => {
    if (server) await new Promise(resolve => server.close(resolve))
    try {
        const db = require('../dist/config/database.config')
        await db.getPool().end()
    } catch {
        // A API em processo pode não ter subido.
    }
    if (pool) await pool.end()
    if (originalUrl) process.env.DATABASE_URL = originalUrl
    if (adminPool) {
        await adminPool.query(`DROP DATABASE IF EXISTS ${scratchName} WITH (FORCE)`)
        await adminPool.end()
    }
})

test('search area keeps only neighborhood or city, never the typed address', () => {
    const { searchArea } = require('../dist/modules/admin-metrics/search-log')
    assert.deepEqual(searchArea('Rua Secreta, 42 - Bela Vista, São Paulo - SP, 01310-100'), { area_kind: 'neighborhood', area: 'Bela Vista', city: 'São Paulo' })
    assert.deepEqual(searchArea('Av. Paulista, 1000, São Paulo'), { area_kind: 'city', area: 'São Paulo', city: 'São Paulo' })
    assert.deepEqual(searchArea('Moinhos de Vento, Porto Alegre - RS'), { area_kind: 'neighborhood', area: 'Moinhos de Vento', city: 'Porto Alegre' })
    assert.deepEqual(searchArea('Porto Alegre'), { area_kind: 'city', area: 'Porto Alegre', city: 'Porto Alegre' })
    assert.deepEqual(searchArea('Rua das Flores 123'), { area_kind: 'unknown', area: null, city: null })
    assert.deepEqual(searchArea('Rua das Flores'), { area_kind: 'unknown', area: null, city: null })
    assert.deepEqual(searchArea('01310-100'), { area_kind: 'unknown', area: null, city: null })
})

test('metrics are admin only and validate the week', async () => {
    assert.equal((await request('/admin/metrics')).status, 401)
    assert.equal((await request('/admin/metrics', tokens.tutor)).status, 403)
    assert.equal((await request('/admin/metrics', tokens.provider)).status, 403)
    assert.equal((await request('/admin/metrics?week=2026-12-01', tokens.admin)).status, 400) // terça
    assert.equal((await request('/admin/metrics?week=2026-13-01', tokens.admin)).status, 400)
    assert.equal((await request('/admin/metrics?week=30/11/2026', tokens.admin)).status, 400)
    assert.equal((await request('/admin/metrics?week=2026-11-30&x=1', tokens.admin)).status, 400)
    const future = await request(`/admin/metrics?week=${addDays(currentMonday(), 7)}`, tokens.admin)
    assert.equal(future.status, 400)
    assert.equal(future.body.message, 'A semana escolhida ainda não começou.')
})

test('weekly indicators match the known data', async () => {
    const response = await request(`/admin/metrics?week=${WEEK}`, tokens.admin)
    assert.equal(response.status, 200, JSON.stringify(response.body))
    const data = response.body.data
    assert.equal(data.timezone, 'America/Sao_Paulo')
    assert.deepEqual(data.week, { start: WEEK, end: '2026-12-06', is_current: false })
    assert.deepEqual(data.previous_week, { start: PREVIOUS, end: '2026-11-29' })
    assert.equal(data.next_week_start, '2026-12-07')
    assert.equal(data.current_week_start, currentMonday())

    // Pedidos criados (fronteiras da semana em America/Sao_Paulo).
    assert.equal(data.current.requests_created, 5)
    assert.equal(data.previous.requests_created, 2)
    // Aceite = aceitos ÷ (aceitos + recusados), entre os pedidos criados na semana.
    assert.deepEqual(data.current.acceptance, { rate_percent: 75, accepted: 3, answered: 4 })
    assert.deepEqual(data.previous.acceptance, { rate_percent: 0, accepted: 0, answered: 1 })
    // Mediana de dias entre envio do cadastro e primeiro pedido: W = mediana(6; 2,5) = 4,25 → 4,3; P = 4.
    assert.deepEqual(data.current.time_to_first_request, { median_days: 4.3, providers: 2, without_submission: 1 })
    assert.deepEqual(data.previous.time_to_first_request, { median_days: 4, providers: 1, without_submission: 0 })
    // Ativos agora: serviço ativo e dia aberto (A e E).
    assert.equal(data.active_providers.count, 2)
    assert.ok(!Number.isNaN(Date.parse(data.active_providers.as_of)))
    // Buscas.
    assert.equal(data.searches_tracking_started_on, '2026-11-25')
    assert.deepEqual(data.current.searches, { tracked: true, partially_tracked: false, total: 6, without_result: 4 })
    assert.deepEqual(data.previous.searches, { tracked: true, partially_tracked: true, total: 1, without_result: 1 })
    assert.deepEqual(data.without_result_by_area, [
        { area_kind: 'neighborhood', area: 'Moinhos de Vento', city: 'Porto Alegre', searches: 3 },
        { area_kind: 'city', area: 'Canoas', city: 'Canoas', searches: 1 },
    ])

    // Semana sem nenhum dado, antes do registro de buscas.
    const empty = await request('/admin/metrics?week=2026-11-09', tokens.admin)
    assert.equal(empty.status, 200)
    assert.equal(empty.body.data.current.requests_created, 0)
    assert.deepEqual(empty.body.data.current.acceptance, { rate_percent: null, accepted: 0, answered: 0 })
    assert.deepEqual(empty.body.data.current.time_to_first_request, { median_days: null, providers: 0, without_submission: 0 })
    assert.deepEqual(empty.body.data.current.searches, { tracked: false, partially_tracked: false, total: 0, without_result: 0 })
    assert.deepEqual(empty.body.data.without_result_by_area, [])
})

test('tutor search is recorded without personal data and never breaks the search', async () => {
    const columns = (await pool.query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'search_log' ORDER BY ordinal_position",
    )).rows.map(row => row.column_name)
    assert.deepEqual(columns, ['id', 'searched_on', 'area_kind', 'area', 'city', 'service_id', 'category_id', 'has_result'])

    const before = Number((await pool.query('SELECT COUNT(*) FROM search_log')).rows[0].count)
    const typed = 'Rua Secreta, 42 - Bela Vista, São Paulo - SP, 01310-100'
    // Com resultado: perto de A, filtrando o serviço que A oferece.
    const hit = await request(`/providers/coverage?address=${encodeURIComponent('Rua Padre Chagas, 300 - Moinhos de Vento, Porto Alegre - RS')}&latitude=-30.0250&longitude=-51.2010&service_id=${ids.service}&q=Prof`, tokens.tutor)
    assert.equal(hit.status, 200, JSON.stringify(hit.body))
    assert.equal(hit.body.data.providers.length, 1)
    // Sem resultado: longe de todos.
    const miss = await request(`/providers/coverage?address=${encodeURIComponent(typed)}&latitude=-23.5614&longitude=-46.6559&category_id=${ids.category}`, tokens.tutor)
    assert.equal(miss.status, 200)
    assert.equal(miss.body.data.providers.length, 0)
    // Profissional buscando não conta como busca de tutor.
    assert.equal((await request(`/providers/coverage?address=${encodeURIComponent(typed)}&latitude=-23.5614&longitude=-46.6559`, tokens.provider)).status, 200)

    const rows = (await pool.query(
        "SELECT to_char(searched_on, 'YYYY-MM-DD') AS searched_on, area_kind, area, city, service_id, category_id, has_result FROM search_log ORDER BY id DESC LIMIT 2",
    )).rows.reverse()
    assert.equal(Number((await pool.query('SELECT COUNT(*) FROM search_log')).rows[0].count), before + 2)
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())
    assert.deepEqual(rows, [
        { searched_on: today, area_kind: 'neighborhood', area: 'Moinhos de Vento', city: 'Porto Alegre', service_id: ids.service, category_id: null, has_result: true },
        { searched_on: today, area_kind: 'neighborhood', area: 'Bela Vista', city: 'São Paulo', service_id: null, category_id: ids.category, has_result: false },
    ])
    // Nada do endereço digitado, do texto livre, das coordenadas ou do usuário.
    const dump = JSON.stringify((await pool.query('SELECT searched_on::text, area_kind, area, city, has_result FROM search_log')).rows)
    for (const secret of ['Secreta', 'Padre Chagas', '42', '300', '01310', '-23.56', '-30.02', '-46.65', '-51.20', 'Prof', ids.tutor, ids.userA]) {
        assert.ok(!dump.includes(secret), `registro contém "${secret}"`)
    }

    // A semana atual mostra as buscas novas.
    const current = await request('/admin/metrics', tokens.admin)
    assert.equal(current.status, 200)
    assert.equal(current.body.data.week.start, currentMonday())
    assert.equal(current.body.data.week.is_current, true)
    assert.equal(current.body.data.next_week_start, null)
    assert.ok(current.body.data.current.searches.total >= 2)
    assert.ok(current.body.data.without_result_by_area.some(row => row.area === 'Bela Vista' && row.city === 'São Paulo'))

    // Falha na gravação: a busca responde igual e nada é gravado.
    await pool.query('ALTER TABLE search_log RENAME TO search_log_off')
    try {
        const resilient = await request(`/providers/coverage?address=${encodeURIComponent(typed)}&latitude=-30.0250&longitude=-51.2010`, tokens.tutor)
        assert.equal(resilient.status, 200, JSON.stringify(resilient.body))
        assert.equal(resilient.body.data.providers.length, 1)
    } finally {
        await pool.query('ALTER TABLE search_log_off RENAME TO search_log')
    }
    assert.equal(Number((await pool.query('SELECT COUNT(*) FROM search_log')).rows[0].count), before + 2)
})
