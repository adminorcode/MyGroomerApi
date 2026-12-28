// Épico 060, ticket 064: consulta de atendimentos pela equipe (só leitura, D10).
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
// O histórico do detalhe lê o rastro do admin (069).
const auditTarget = '029_admin_audit_log.sql'
const scratchName = `mygroomer_m064_${randomBytes(4).toString('hex')}`

const ids = {
    tutorAna: randomUUID(), tutorBruno: randomUUID(), proCarla: randomUUID(), proDiego: randomUUID(), admin: randomUUID(),
    providerCarla: randomUUID(), providerDiego: randomUUID(), service: randomUUID(), offerCarla: randomUUID(), offerDiego: randomUUID(),
    pet: randomUUID(),
}
// Atendimentos (instantes em UTC). b2 cai em 09/03 no horário de Brasília (23h30), embora seja 10/03 em UTC.
const bookings = {
    b1: { id: randomUUID(), at: '2026-03-01T13:00:00Z', status: 'completed', customer: 'tutorAna', offer: 'offerCarla' },
    b2: { id: randomUUID(), at: '2026-03-10T02:30:00Z', status: 'confirmed', customer: 'tutorBruno', offer: 'offerCarla' },
    b3: { id: randomUUID(), at: '2026-03-10T15:00:00Z', status: 'cancelled', customer: 'tutorAna', offer: 'offerDiego' },
    b4: { id: randomUUID(), at: '2026-03-20T12:00:00Z', status: 'pending_confirmation', customer: 'tutorBruno', offer: 'offerDiego' },
    b5: { id: randomUUID(), at: '2026-04-02T12:00:00Z', status: 'confirmed', customer: 'tutorAna', offer: 'offerCarla' },
}
const newestFirst = ['b5', 'b4', 'b3', 'b2', 'b1'].map(key => bookings[key].id)

let adminPool
let pool
let server
let base
let originalUrl
const tokens = {}

const request = async (route, method = 'GET', body, token) => {
    const response = await fetch(base + route, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
    })
    const text = await response.text()
    let parsed = {}
    try { parsed = text ? JSON.parse(text) : {} } catch { parsed = { raw: text } }
    return { status: response.status, body: parsed }
}
const asAdmin = route => request(route, 'GET', undefined, tokens.admin)
const listIds = response => response.body.data.items.map(item => item.id)

const applyMigration = async name => {
    const client = await pool.connect()
    try {
        await client.query(readFileSync(path.join(migrationsDir, name), 'utf8'))
    } finally {
        await client.query('RESET search_path').catch(() => {})
        client.release()
    }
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
    assert.ok(files.includes(auditTarget))
    // Todas as migrations: o `authenticate` lê colunas de migrations posteriores (ex.: 032 do 065).
    for (const name of files) await applyMigration(name)

    await pool.query(
        `INSERT INTO users(id, name, email, password, role, email_verified_at, phone_number) VALUES
         ($1,'Ana Tutora','ana-${ids.tutorAna}@mygroomer.test','x','customer',NOW(),'51987654321'),
         ($2,'Bruno Silva','bruno-${ids.tutorBruno}@mygroomer.test','x','customer',NOW(),NULL),
         ($3,'Carla Groomer','carla-${ids.proCarla}@mygroomer.test','x','provider',NOW(),'51912345678'),
         ($4,'Diego Pet','diego-${ids.proDiego}@mygroomer.test','x','provider',NOW(),NULL),
         ($5,'Equipe Ana','admin-${ids.admin}@mygroomer.test','x','admin',NOW(),NULL)`,
        [ids.tutorAna, ids.tutorBruno, ids.proCarla, ids.proDiego, ids.admin],
    )
    await pool.query(
        'INSERT INTO providers(id, user_id, travel_gap_minutes, manual_fit) VALUES ($1,$2,30,false), ($3,$4,30,false)',
        [ids.providerCarla, ids.proCarla, ids.providerDiego, ids.proDiego],
    )
    await pool.query("INSERT INTO services(id, name) VALUES ($1, 'Banho')", [ids.service])
    await pool.query(
        `INSERT INTO provider_services(id, provider_id, service_id, price, custom_name) VALUES
         ($1,$2,$3,80,NULL), ($4,$5,$3,120,'Banho e tosa completa')`,
        [ids.offerCarla, ids.providerCarla, ids.service, ids.offerDiego, ids.providerDiego],
    )
    await pool.query(
        "INSERT INTO pets(id, owner_id, name, species, breed, size, age_years, weight_kg) VALUES ($1,$2,'Josefino','dog','SRD','small',4,8.5)",
        [ids.pet, ids.tutorAna],
    )
    for (const [key, booking] of Object.entries(bookings)) {
        await pool.query(
            `INSERT INTO bookings(id, customer_id, provider_service_id, scheduled_at, booking_status, customer_location,
                pet_id, service_price, duration_minutes, travel_minutes, created_at, updated_at, completed_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,60,$9,$10,$10,$11)`,
            [
                booking.id, ids[booking.customer], ids[booking.offer], booking.at, booking.status,
                key === 'b1' ? 'Rua das Flores, 100 - Moinhos de Vento, Porto Alegre - RS' : 'Endereço de teste',
                key === 'b1' ? ids.pet : null,
                key === 'b1' ? 95.5 : null,
                key === 'b1' ? 20 : null,
                '2026-02-20T12:00:00Z',
                booking.status === 'completed' ? '2026-03-01T15:00:00Z' : null,
            ],
        )
    }
    // b1: pagamento, avaliação e uma troca de status feita pela equipe (rastro do 069).
    await pool.query(
        "INSERT INTO payments(booking_id, customer_id, amount, payment_status, payment_date) VALUES ($1,$2,95.5,'success','2026-02-21T10:00:00Z')",
        [bookings.b1.id, ids.tutorAna],
    )
    await pool.query(
        "INSERT INTO reviews(customer_id, provider_user_id, booking_id, rating, comment) VALUES ($1,$2,$3,5,'Atendimento ótimo')",
        [ids.tutorAna, ids.proCarla, bookings.b1.id],
    )
    await pool.query(
        `INSERT INTO admin_audit_log(actor_id, actor_name, action, target_type, target_id, changes, created_at)
         VALUES ($1,'Equipe Ana','booking.status.change','booking',$2,$3::jsonb,'2026-03-01T14:00:00Z')`,
        [ids.admin, bookings.b1.id, JSON.stringify({ booking_status: { from: 'in_progress', to: 'completed' } })],
    )
    // Atualização posterior aos eventos conhecidos, para a linha "última atualização".
    await pool.query("UPDATE bookings SET updated_at = '2026-03-02T09:00:00Z' WHERE id = $1", [bookings.b1.id])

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
    tokens.tutor = generateJwtToken({ id: ids.tutorAna, role: 'customer' })
    tokens.professional = generateJwtToken({ id: ids.proCarla, role: 'provider' })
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

test('só a equipe consulta: 401 sem token e 403 para tutor e profissional', async () => {
    for (const route of ['/admin/bookings', `/admin/bookings/${bookings.b1.id}`]) {
        assert.equal((await request(route)).status, 401, route)
        const tutor = await request(route, 'GET', undefined, tokens.tutor)
        assert.equal(tutor.status, 403, route)
        assert.equal(tutor.body.message, 'Acesso exclusivo do administrador')
        assert.equal((await request(route, 'GET', undefined, tokens.professional)).status, 403, route)
    }
})

test('AC-01: lista de todos os profissionais, mais recente primeiro, com as colunas e paginada', async () => {
    const all = await asAdmin('/admin/bookings')
    assert.equal(all.status, 200, JSON.stringify(all.body))
    assert.equal(all.body.data.total, 5)
    assert.equal(all.body.data.page, 1)
    assert.equal(all.body.data.page_size, 20)
    assert.deepEqual(listIds(all), newestFirst)
    const providers = new Set(all.body.data.items.map(item => item.provider_name))
    assert.deepEqual([...providers].sort(), ['Carla Groomer', 'Diego Pet'])

    const first = all.body.data.items.find(item => item.id === bookings.b1.id)
    assert.equal(first.scheduled_at, '2026-03-01T13:00:00.000Z')
    assert.equal(first.customer_name, 'Ana Tutora')
    assert.equal(first.provider_name, 'Carla Groomer')
    assert.equal(first.service_name, 'Banho')
    assert.equal(first.booking_status, 'completed')
    assert.equal(first.price, 95.5)
    const custom = all.body.data.items.find(item => item.id === bookings.b4.id)
    assert.equal(custom.service_name, 'Banho e tosa completa')
    assert.equal(custom.price, 120)

    const page1 = await asAdmin('/admin/bookings?page_size=2')
    const page2 = await asAdmin('/admin/bookings?page_size=2&page=2')
    const page3 = await asAdmin('/admin/bookings?page_size=2&page=3')
    const beyond = await asAdmin('/admin/bookings?page_size=2&page=4')
    assert.deepEqual(listIds(page1), newestFirst.slice(0, 2))
    assert.deepEqual(listIds(page2), newestFirst.slice(2, 4))
    assert.deepEqual(listIds(page3), newestFirst.slice(4))
    assert.deepEqual(listIds(beyond), [])
    assert.equal(page2.body.data.total, 5)

    for (const bad of ['page=0', 'page=x', 'page_size=0', 'page_size=51', 'sort=asc']) {
        assert.equal((await asAdmin(`/admin/bookings?${bad}`)).status, 400, bad)
    }
})

test('AC-02: filtros por status, período e nome', async () => {
    const confirmed = await asAdmin('/admin/bookings?status=confirmed')
    assert.deepEqual(listIds(confirmed), [bookings.b5.id, bookings.b2.id])
    assert.equal(confirmed.body.data.total, 2)
    assert.equal((await asAdmin('/admin/bookings?status=archived')).status, 400)

    // Período pela data do atendimento no horário de Brasília, dias inclusivos.
    const ninth = await asAdmin('/admin/bookings?from=2026-03-09&to=2026-03-09')
    assert.deepEqual(listIds(ninth), [bookings.b2.id])
    const tenth = await asAdmin('/admin/bookings?from=2026-03-10&to=2026-03-10')
    assert.deepEqual(listIds(tenth), [bookings.b3.id])
    const march = await asAdmin('/admin/bookings?from=2026-03-01&to=2026-03-31')
    assert.deepEqual(listIds(march), newestFirst.slice(1))
    assert.deepEqual(listIds(await asAdmin('/admin/bookings?from=2026-03-20')), [bookings.b5.id, bookings.b4.id])
    assert.deepEqual(listIds(await asAdmin('/admin/bookings?to=2026-03-01')), [bookings.b1.id])

    // Busca por parte do nome do tutor ou do profissional, sem diferenciar maiúsculas.
    assert.deepEqual(listIds(await asAdmin('/admin/bookings?q=bruno')), [bookings.b4.id, bookings.b2.id])
    assert.deepEqual(listIds(await asAdmin('/admin/bookings?q=DIEGO')), [bookings.b4.id, bookings.b3.id])
    assert.deepEqual(listIds(await asAdmin(`/admin/bookings?q=${encodeURIComponent('  tutora ')}`)), [bookings.b5.id, bookings.b3.id, bookings.b1.id])
    assert.deepEqual(listIds(await asAdmin(`/admin/bookings?q=${encodeURIComponent('%')}`)), [])
    assert.deepEqual(listIds(await asAdmin('/admin/bookings?q=ninguem')), [])
    assert.equal((await asAdmin(`/admin/bookings?q=${'a'.repeat(101)}`)).status, 400)

    // Combinados.
    const combined = await asAdmin('/admin/bookings?status=confirmed&from=2026-03-01&to=2026-03-31&q=carla')
    assert.deepEqual(listIds(combined), [bookings.b2.id])
})

test('AC-mascara: data inválida e fim antes do início recusados com a mensagem no campo', async () => {
    for (const [query, field] of [
        ['from=2026-02-30', 'from'],
        ['to=2026-13-01', 'to'],
        ['from=10/03/2026', 'from'],
        ['from=2026-3-1', 'from'],
        ['from=1999-12-31', 'from'],
        ['to=2101-01-01', 'to'],
    ]) {
        const response = await asAdmin(`/admin/bookings?${query}`)
        assert.equal(response.status, 400, query)
        assert.equal(response.body.errors[0].field, field, query)
        assert.equal(response.body.errors[0].message, 'Data inválida. Use uma data real no formato AAAA-MM-DD.', query)
    }
    const reversed = await asAdmin('/admin/bookings?from=2026-03-10&to=2026-03-09')
    assert.equal(reversed.status, 400)
    assert.deepEqual(reversed.body.errors, [{ field: 'to', message: 'A data final não pode ser anterior à data inicial.' }])
    assert.equal((await asAdmin('/admin/bookings?from=2026-02-28&to=2026-02-28')).status, 200)
    assert.equal((await asAdmin('/admin/bookings?from=2028-02-29')).status, 200)
})

test('AC-03: detalhe com pet, endereço, valores, histórico de status e avaliação', async () => {
    const detail = await asAdmin(`/admin/bookings/${bookings.b1.id}`)
    assert.equal(detail.status, 200, JSON.stringify(detail.body))
    const data = detail.body.data
    assert.equal(data.customer_name, 'Ana Tutora')
    assert.equal(data.customer_phone, '51987654321')
    assert.equal(data.provider_name, 'Carla Groomer')
    assert.equal(data.customer_location, 'Rua das Flores, 100 - Moinhos de Vento, Porto Alegre - RS')
    assert.deepEqual(data.pet, { id: ids.pet, name: 'Josefino', species: 'dog', breed: 'SRD', size: 'small', age_years: 4, weight_kg: 8.5 })
    assert.equal(data.price, 95.5)
    assert.equal(data.duration_minutes, 60)
    // Plano 074: gato não tem porte, e o app já instalado quebra com nulo.
    await pool.query("UPDATE pets SET species = 'cat', size = NULL WHERE id = $1", [ids.pet])
    const cat = (await asAdmin(`/admin/bookings/${bookings.b1.id}`)).body.data.pet
    await pool.query("UPDATE pets SET species = 'dog', size = 'small' WHERE id = $1", [ids.pet])
    assert.deepEqual([cat.species, cat.size], ['cat', ''])
    assert.equal(data.travel_minutes, 20)
    assert.equal(data.payments.length, 1)
    assert.equal(data.payments[0].amount, 95.5)
    assert.equal(data.payments[0].status, 'success')
    assert.equal(data.review.rating, 5)
    assert.equal(data.review.comment, 'Atendimento ótimo')
    assert.deepEqual(data.history.map(event => event.kind), ['created', 'payment', 'admin_status_change', 'completed', 'last_update'])
    const adminChange = data.history.find(event => event.kind === 'admin_status_change')
    assert.equal(adminChange.actor_name, 'Equipe Ana')
    assert.equal(adminChange.from_status, 'in_progress')
    assert.equal(adminChange.status, 'completed')
    assert.equal(data.history.at(-1).status, 'completed')

    // Sem pet, sem avaliação e sem pagamento: campos vazios, não erro.
    const plain = await asAdmin(`/admin/bookings/${bookings.b4.id}`)
    assert.equal(plain.status, 200)
    assert.equal(plain.body.data.pet, null)
    assert.equal(plain.body.data.review, null)
    assert.deepEqual(plain.body.data.payments, [])
    assert.deepEqual(plain.body.data.history.map(event => event.kind), ['created'])
    assert.equal(plain.body.data.price, 120)

    assert.equal((await asAdmin(`/admin/bookings/${randomUUID()}`)).status, 404)
    assert.equal((await asAdmin('/admin/bookings/nao-e-uuid')).status, 400)
})

test('AC-04: só leitura — nenhuma rota de escrita e nada muda no banco', async () => {
    const snapshot = async () => (await pool.query('SELECT id, booking_status, updated_at FROM bookings ORDER BY id')).rows
    const before = await snapshot()
    for (const [method, route, body] of [
        ['POST', '/admin/bookings', {}],
        ['PATCH', `/admin/bookings/${bookings.b4.id}`, { booking_status: 'cancelled' }],
        ['PUT', `/admin/bookings/${bookings.b4.id}`, { booking_status: 'cancelled' }],
        ['DELETE', `/admin/bookings/${bookings.b4.id}`, undefined],
        ['PATCH', `/admin/bookings/${bookings.b4.id}/status`, { booking_status: 'cancelled' }],
        ['POST', `/admin/bookings/${bookings.b4.id}/cancel`, {}],
    ]) {
        assert.equal((await request(route, method, body, tokens.admin)).status, 404, `${method} ${route}`)
    }
    await asAdmin('/admin/bookings')
    await asAdmin(`/admin/bookings/${bookings.b1.id}`)
    assert.deepEqual(await snapshot(), before)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM admin_audit_log WHERE target_type = 'booking'")).rows[0].n, 1)
})
