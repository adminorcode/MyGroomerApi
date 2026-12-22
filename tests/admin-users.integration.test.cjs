// Ticket 065 (épico 060): seção Usuários do admin e suspensão de conta (D05).
// Roda num banco descartável criado no PostgreSQL local, com a API montada em processo
// numa porta efêmera. Não toca em mygroomer_dev nem na API do usuário em :3000.
require('dotenv').config({ quiet: true })
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID, randomBytes } = require('node:crypto')
const { readdirSync, readFileSync } = require('node:fs')
const path = require('node:path')
const bcrypt = require('bcrypt')
const { Pool } = require('pg')

const migrationsDir = path.resolve(__dirname, '../migrations')
const target = '032_user_suspension.sql'
const scratchName = `mygroomer_m065_${randomBytes(4).toString('hex')}`
const PASSWORD = 'senha-de-teste'

const ids = {
    tutor: randomUUID(), professional: randomUUID(), admin: randomUUID(), otherAdmin: randomUUID(),
    provider: randomUUID(), service: randomUUID(), offer: randomUUID(), type: randomUUID(), pet: randomUUID(),
    openBooking: randomUUID(), doneBooking: randomUUID(),
}
const tag = ids.tutor.slice(0, 8)
const emails = {
    tutor: `tutora-${tag}@mygroomer.test`,
    professional: `groomer-${tag}@mygroomer.test`,
    admin: `equipe-${tag}@mygroomer.test`,
}
// Base do profissional e endereço do tutor: ~1 km de distância, raio de 5 km.
const BASE = { latitude: -30.0346, longitude: -51.2177 }
const TUTOR = { latitude: -30.0277, longitude: -51.2287 }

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

const coverage = token => request(
    `/providers/coverage?address=${encodeURIComponent('Rua do Tutor, 10')}&latitude=${TUTOR.latitude}&longitude=${TUTOR.longitude}`,
    'GET', undefined, token,
)
const foundInSearch = response => response.body.data.providers.some(provider => provider.provider_id === ids.provider)
const auditRows = async userId => (await pool.query(
    "SELECT action, reason, actor_id, changes FROM admin_audit_log WHERE target_type = 'user' AND target_id = $1 ORDER BY created_at, id",
    [userId],
)).rows
const userRow = async userId => (await pool.query(
    'SELECT suspended_at, suspension_reason, suspended_by, account_notice_status, account_notice_recorded_at FROM users WHERE id = $1',
    [userId],
)).rows[0]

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
    // 066: aplica todas as migrations (a busca e o perfil leem `reviews.hidden_at`, da 033).
    for (const name of files) await applyMigration(name)

    const hash = await bcrypt.hash(PASSWORD, 4)
    await pool.query(
        `INSERT INTO users(id, name, email, password, role, email_verified_at, phone_number, created_at) VALUES
         ($1,'Tutora Bia',$2,$7,'customer',NOW(),'51987654321',NOW() - interval '3 days'),
         ($3,'Groomer Caio',$4,$7,'provider',NOW(),'51912345678',NOW() - interval '2 days'),
         ($5,'Equipe Ana',$6,$7,'admin',NOW(),NULL,NOW() - interval '1 day'),
         ($8,'Equipe Beto','beto-${tag}@mygroomer.test',$7,'admin',NOW(),NULL,NOW())`,
        [ids.tutor, emails.tutor, ids.professional, emails.professional, ids.admin, emails.admin, hash, ids.otherAdmin],
    )
    await pool.query(
        `INSERT INTO providers(id, user_id, is_verified, travel_gap_minutes, manual_fit, base_address, base_latitude, base_longitude, radius_km)
         VALUES ($1,$2,true,30,false,'Rua da Base, 100 - Porto Alegre',$3,$4,5)`,
        [ids.provider, ids.professional, BASE.latitude, BASE.longitude],
    )
    await pool.query("INSERT INTO professional_types(id, name, is_active) VALUES ($1, 'Groomer', true)", [ids.type])
    await pool.query('INSERT INTO provider_professional_types(provider_id, professional_type_id) VALUES ($1, $2)', [ids.provider, ids.type])
    await pool.query(`INSERT INTO services(id, name, is_active) VALUES ($1, 'Banho ${tag}', true)`, [ids.service])
    await pool.query(
        'INSERT INTO provider_services(id, provider_id, service_id, price, is_active) VALUES ($1,$2,$3,80,true)',
        [ids.offer, ids.provider, ids.service],
    )
    await pool.query(
        `INSERT INTO provider_weekdays(provider_id, weekday, start_minute, end_minute, break_start_minute, break_end_minute)
         VALUES ($1, 1, 540, 1080, 720, 780), ($1, 3, 540, 1020, NULL, NULL)`,
        [ids.provider],
    )
    await pool.query(
        "INSERT INTO pets(id, owner_id, name, species, breed, size, age_years) VALUES ($1,$2,'Thor','dog','Vira-lata','medium',4)",
        [ids.pet, ids.tutor],
    )
    await pool.query(
        `INSERT INTO bookings(id, customer_id, provider_service_id, pet_id, scheduled_at, booking_status, duration_minutes, service_price) VALUES
         ($1,$3,$4,$5,NOW() + interval '2 days','pending_confirmation',60,80),
         ($2,$3,$4,$5,NOW() - interval '5 days','completed',60,80)`,
        [ids.openBooking, ids.doneBooking, ids.tutor, ids.offer, ids.pet],
    )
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

test('migration 032 keeps the suspension consistent and never suspends an admin', async () => {
    await assert.rejects(pool.query("UPDATE users SET suspended_at = now() WHERE id = $1", [ids.tutor]))
    await assert.rejects(pool.query("UPDATE users SET suspended_at = now(), suspension_reason = '  ' WHERE id = $1", [ids.tutor]))
    await assert.rejects(pool.query("UPDATE users SET suspended_at = now(), suspension_reason = 'x' WHERE id = $1", [ids.admin]))
    await assert.rejects(pool.query("UPDATE users SET account_notice_status = 'queued', account_notice_recorded_at = now() WHERE id = $1", [ids.tutor]))
    assert.equal((await userRow(ids.tutor)).suspended_at, null)
})

test('admin finds, inspects, suspends and reactivates accounts', async () => {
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
    tokens.admin = generateJwtToken({ id: ids.admin, role: 'admin' })

    // Sessões abertas antes da suspensão, pelo login de verdade.
    const tutorLogin = await request('/auth/login', 'POST', { email: emails.tutor, password: PASSWORD })
    assert.equal(tutorLogin.status, 200, JSON.stringify(tutorLogin.body))
    tokens.tutor = tutorLogin.body.token
    const proLogin = await request('/auth/login', 'POST', { email: emails.professional, password: PASSWORD })
    assert.equal(proLogin.status, 200)
    tokens.professional = proLogin.body.token
    assert.equal('suspended_at' in proLogin.body.user, false, 'login não expõe campos de suspensão')

    // Recusa a quem não é admin: 401 sem token, 403 para tutor e profissional.
    const reason = { reason: 'Conduta inadequada relatada por tutores.' }
    const routes = [
        ['/admin/users', 'GET', undefined],
        [`/admin/users/${ids.professional}`, 'GET', undefined],
        [`/admin/users/${ids.professional}/suspend`, 'POST', reason],
        [`/admin/users/${ids.professional}/reactivate`, 'POST', reason],
    ]
    for (const [route, method, body] of routes) {
        assert.equal((await request(route, method, body)).status, 401, route)
        assert.equal((await request(route, method, body, tokens.tutor)).status, 403, route)
        assert.equal((await request(route, method, body, tokens.professional)).status, 403, route)
    }

    // AC-01: busca por nome e por e-mail; admin fica fora; papel, cadastro, validação e selo.
    const all = await request('/admin/users', 'GET', undefined, tokens.admin)
    assert.equal(all.status, 200)
    assert.deepEqual(all.body.data.items.map(item => item.id), [ids.professional, ids.tutor])
    assert.equal(all.body.data.total, 2)
    const byName = await request('/admin/users?q=caio', 'GET', undefined, tokens.admin)
    assert.equal(byName.body.data.items.length, 1)
    const pro = byName.body.data.items[0]
    assert.equal(pro.id, ids.professional)
    assert.equal(pro.role, 'provider')
    assert.ok(pro.created_at)
    assert.equal(pro.suspended_at, null)
    assert.deepEqual(pro.provider, { id: ids.provider, is_verified: true, verification_status: 'approved' })
    const byEmail = await request(`/admin/users?q=${encodeURIComponent(`TUTORA-${tag}`)}`, 'GET', undefined, tokens.admin)
    assert.deepEqual(byEmail.body.data.items.map(item => [item.id, item.role, item.provider]), [[ids.tutor, 'customer', null]])
    assert.equal((await request('/admin/users?q=equipe', 'GET', undefined, tokens.admin)).body.data.total, 0)
    assert.equal((await request('/admin/users?q=100%25', 'GET', undefined, tokens.admin)).body.data.total, 0)
    assert.equal((await request('/admin/users?role=customer', 'GET', undefined, tokens.admin)).body.data.items[0].id, ids.tutor)
    assert.equal((await request('/admin/users?role=admin', 'GET', undefined, tokens.admin)).status, 400)
    assert.equal((await request('/admin/users?unknown=1', 'GET', undefined, tokens.admin)).status, 400)

    // AC-02: detalhe do profissional (contato, serviços, área, rotina, contagem) e do tutor (pets).
    const proDetail = await request(`/admin/users/${ids.professional}`, 'GET', undefined, tokens.admin)
    assert.equal(proDetail.status, 200)
    const detail = proDetail.body.data
    assert.equal(detail.email, emails.professional)
    assert.equal(detail.phone_number, '51912345678')
    assert.equal(detail.pets, null)
    assert.deepEqual(detail.provider.professional_types, ['Groomer'])
    assert.deepEqual(detail.provider.services, [{ id: ids.offer, name: `Banho ${tag}`, price: 80, is_active: true }])
    assert.deepEqual(detail.provider.area, { base_address: 'Rua da Base, 100 - Porto Alegre', radius_enabled: true, radius_km: 5 })
    assert.deepEqual(detail.provider.routine.map(day => [day.weekday, day.start_minute, day.end_minute, day.break_start_minute]), [[1, 540, 1080, 720], [3, 540, 1020, null]])
    assert.deepEqual(detail.booking_counts, { pending_confirmation: 1, completed: 1 })
    // AC-04: pedidos abertos listados.
    assert.deepEqual(detail.open_bookings.map(booking => [booking.id, booking.status, booking.counterpart_name, booking.pet_name]), [[ids.openBooking, 'pending_confirmation', 'Tutora Bia', 'Thor']])
    assert.equal(detail.suspension, null)
    assert.deepEqual(detail.history, [])
    const tutorDetail = await request(`/admin/users/${ids.tutor}`, 'GET', undefined, tokens.admin)
    assert.deepEqual(tutorDetail.body.data.pets.map(pet => [pet.name, pet.species, pet.breed]), [['Thor', 'dog', 'Vira-lata']])
    assert.equal(tutorDetail.body.data.provider, null)
    assert.deepEqual(tutorDetail.body.data.booking_counts, { pending_confirmation: 1, completed: 1 })
    assert.equal(tutorDetail.body.data.open_bookings[0].counterpart_name, 'Groomer Caio')
    assert.equal((await request(`/admin/users/${ids.admin}`, 'GET', undefined, tokens.admin)).status, 404)
    assert.equal((await request(`/admin/users/${randomUUID()}`, 'GET', undefined, tokens.admin)).status, 404)
    assert.equal((await request('/admin/users/nao-e-uuid', 'GET', undefined, tokens.admin)).status, 400)

    // Antes da suspensão, o tutor encontra o profissional.
    const searchBefore = await coverage(tokens.tutor)
    assert.equal(searchBefore.status, 200, JSON.stringify(searchBefore.body))
    assert.equal(foundInSearch(searchBefore), true)

    // AC-03: motivo obrigatório; admin não é suspenso.
    for (const body of [{}, { reason: '   ' }, { reason: 'abc' }, { reason: 'x'.repeat(501) }]) {
        assert.equal((await request(`/admin/users/${ids.professional}/suspend`, 'POST', body, tokens.admin)).status, 400, JSON.stringify(body))
    }
    assert.equal((await request(`/admin/users/${ids.otherAdmin}/suspend`, 'POST', reason, tokens.admin)).status, 422)
    assert.equal((await request(`/admin/users/${ids.professional}/reactivate`, 'POST', reason, tokens.admin)).status, 409)
    assert.equal((await userRow(ids.professional)).suspended_at, null)
    assert.deepEqual(await auditRows(ids.professional), [])

    const suspended = await request(`/admin/users/${ids.professional}/suspend`, 'POST', reason, tokens.admin)
    assert.equal(suspended.status, 200, JSON.stringify(suspended.body))
    assert.equal(suspended.body.notice_status, 'logged')
    assert.equal(suspended.body.data.suspension.reason, reason.reason)
    assert.equal(suspended.body.data.suspension.suspended_by_name, 'Equipe Ana')
    assert.equal(suspended.body.data.last_notice.status, 'logged')
    // AC-07: rastro do 069 e histórico no detalhe.
    assert.deepEqual(suspended.body.data.history.map(item => [item.action, item.reason, item.actor_name]), [['user.account.suspend', reason.reason, 'Equipe Ana']])
    const [suspendAudit] = await auditRows(ids.professional)
    assert.equal(suspendAudit.actor_id, ids.admin)
    assert.deepEqual(suspendAudit.changes, { suspended: { from: false, to: true }, role: 'provider', source: 'admin_users' })
    // AC-05: aviso registrado sem envio (modo local).
    const afterSuspend = await userRow(ids.professional)
    assert.equal(afterSuspend.account_notice_status, 'logged')
    assert.ok(afterSuspend.account_notice_recorded_at)
    assert.equal(afterSuspend.suspended_by, ids.admin)
    assert.equal((await request(`/admin/users/${ids.professional}/suspend`, 'POST', reason, tokens.admin)).status, 409)
    assert.equal((await auditRows(ids.professional)).length, 1)

    // AC-03: sessão aberta cortada na requisição seguinte; login recusado com mensagem clara.
    const cut = await request('/providers/me/verification', 'GET', undefined, tokens.professional)
    assert.equal(cut.status, 401)
    assert.equal(cut.body.code, 'account_suspended')
    const refused = await request('/auth/login', 'POST', { email: emails.professional, password: PASSWORD })
    assert.equal(refused.status, 403)
    assert.match(refused.body.message, /suspensa/)
    assert.match(refused.body.message, /responda a esse e-mail/)
    // Senha errada continua 401 sem revelar a situação da conta.
    assert.equal((await request('/auth/login', 'POST', { email: emails.professional, password: 'errada' })).status, 401)
    // O tutor continua entrando.
    assert.equal((await request('/pets', 'GET', undefined, tokens.tutor)).status, 200)

    // D05: profissional suspenso some da busca do tutor; pedidos abertos ficam como estão (AC-04).
    const searchSuspended = await coverage(tokens.tutor)
    assert.equal(searchSuspended.status, 200)
    assert.equal(foundInSearch(searchSuspended), false)
    const bookingNow = (await pool.query('SELECT booking_status FROM bookings WHERE id = $1', [ids.openBooking])).rows[0]
    assert.equal(bookingNow.booking_status, 'pending_confirmation')
    const listed = await request('/admin/users?status=suspended', 'GET', undefined, tokens.admin)
    assert.deepEqual(listed.body.data.items.map(item => item.id), [ids.professional])
    assert.ok(listed.body.data.items[0].suspended_at)

    // AC-06: reativar exige motivo e devolve acesso e busca.
    assert.equal((await request(`/admin/users/${ids.professional}/reactivate`, 'POST', {}, tokens.admin)).status, 400)
    const back = await request(`/admin/users/${ids.professional}/reactivate`, 'POST', { reason: 'Defesa aceita pela equipe.' }, tokens.admin)
    assert.equal(back.status, 200, JSON.stringify(back.body))
    assert.equal(back.body.data.suspension, null)
    assert.deepEqual(back.body.data.history.map(item => item.action), ['user.account.reactivate', 'user.account.suspend'])
    assert.equal((await userRow(ids.professional)).suspended_at, null)
    assert.equal((await request('/providers/me/verification', 'GET', undefined, tokens.professional)).status, 200)
    assert.equal((await request('/auth/login', 'POST', { email: emails.professional, password: PASSWORD })).status, 200)
    assert.equal(foundInSearch(await coverage(tokens.tutor)), true)

    // Tutor suspenso: também perde a sessão e não entra.
    const tutorSuspended = await request(`/admin/users/${ids.tutor}/suspend`, 'POST', { reason: 'Pagamentos contestados.' }, tokens.admin)
    assert.equal(tutorSuspended.status, 200)
    assert.equal((await coverage(tokens.tutor)).status, 401)
    assert.equal((await request('/auth/login', 'POST', { email: emails.tutor, password: PASSWORD })).status, 403)
    // O admin que suspendeu continua com acesso normal.
    assert.equal((await request('/admin/users', 'GET', undefined, tokens.admin)).status, 200)
    // Histórico também pelo rastro do 069.
    const audit = await request(`/admin/audit-log?target_type=user&target_id=${ids.tutor}`, 'GET', undefined, tokens.admin)
    assert.deepEqual(audit.body.data.items.map(item => item.action), ['user.account.suspend'])
    assert.equal((await request(`/admin/users/${ids.tutor}/reactivate`, 'POST', { reason: 'Pagamentos regularizados.' }, tokens.admin)).status, 200)
    assert.equal((await request('/auth/login', 'POST', { email: emails.tutor, password: PASSWORD })).status, 200)
})

test('suspendUser rolls back when the audit record fails', async () => {
    const { suspendUser } = require('../dist/modules/admin-users/admin-users.service')
    // Autor inexistente: a escrita ou o registro no rastro falha e nada fica gravado (contrato do 069).
    await assert.rejects(suspendUser(randomUUID(), ids.tutor, 'Motivo de teste do rastro.'))
    assert.equal((await userRow(ids.tutor)).suspended_at, null)
})

test('admin edits account data, role and keeps the audit trail (075)', async () => {
    const extra = randomUUID()
    const extraEmail = `rafa-${tag}@mygroomer.test`
    const hash = await bcrypt.hash(PASSWORD, 4)
    await pool.query(
        "INSERT INTO users(id, name, email, password, role, email_verified_at, phone_number) VALUES ($1,'Rafa Tutor',$2,$3,'customer',NOW(),'+5551987650000')",
        [extra, extraEmail, hash],
    )
    const login = await request('/auth/login', 'POST', { email: extraEmail, password: PASSWORD })
    assert.equal(login.status, 200)
    const extraToken = login.body.token
    const reason = 'Pedido do próprio usuário pelo suporte.'
    const patch = (userId, body, token = tokens.admin) => request(`/admin/users/${userId}`, 'PATCH', body, token)

    // Só admin edita.
    assert.equal((await patch(extra, { name: 'X', reason }, extraToken)).status, 403)
    assert.equal((await request(`/admin/users/${extra}`, 'PATCH', { name: 'X', reason })).status, 401)

    // Validação: motivo, ao menos um campo, telefone, e-mail, campo desconhecido.
    assert.equal((await patch(extra, { name: 'Rafa' })).status, 400)
    assert.equal((await patch(extra, { reason })).status, 400)
    assert.equal((await patch(extra, { phone_number: '51 9999', reason })).status, 400)
    assert.equal((await patch(extra, { phone_number: '+5501987654321', reason })).status, 400)
    assert.equal((await patch(extra, { email: 'sem-arroba', reason })).status, 400)
    assert.equal((await patch(extra, { name: '   ', reason })).status, 400)
    assert.equal((await patch(extra, { password: 'x', reason })).status, 400)
    // E-mail de outra conta, mesmo com outra caixa: 409.
    assert.equal((await patch(extra, { email: emails.tutor.toUpperCase(), reason })).status, 409)
    // Tutor sem telefone: 422. Admin não é editável: 422.
    assert.equal((await patch(extra, { phone_number: null, reason })).status, 422)
    assert.equal((await patch(ids.otherAdmin, { name: 'Beto', reason })).status, 422)

    const edited = await patch(extra, {
        name: 'Rafaela Souza', email: `rafaela-${tag}@mygroomer.test`, phone_number: '+5551912340000', address: '  Rua Nova, 5  ', reason,
    })
    assert.equal(edited.status, 200, JSON.stringify(edited.body))
    assert.deepEqual(edited.body.changed.sort(), ['address', 'email', 'name', 'phone_number'])
    assert.equal(edited.body.data.name, 'Rafaela Souza')
    assert.equal(edited.body.data.address, 'Rua Nova, 5')
    assert.equal(edited.body.data.phone_number, '+5551912340000')
    // Login passa a ser pelo e-mail novo. A sessão aberta continua (papel não mudou).
    assert.notEqual((await request('/auth/login', 'POST', { email: extraEmail, password: PASSWORD })).status, 200)
    assert.equal((await request('/auth/login', 'POST', { email: `rafaela-${tag}@mygroomer.test`, password: PASSWORD })).status, 200)
    assert.equal((await request('/admin/users', 'GET', undefined, extraToken)).status, 403)

    // Sem mudança real: 200 sem novo registro no rastro.
    const before = (await auditRows(extra)).length
    const same = await patch(extra, { name: 'Rafaela Souza', reason })
    assert.equal(same.status, 200)
    assert.deepEqual(same.body.changed, [])
    assert.equal((await auditRows(extra)).length, before)

    // Troca de papel: tutor vira profissional, ganha registro de profissional sem selo e perde a sessão antiga.
    const toProvider = await patch(extra, { role: 'provider', reason })
    assert.equal(toProvider.status, 200, JSON.stringify(toProvider.body))
    assert.equal(toProvider.body.data.role, 'provider')
    assert.equal(toProvider.body.data.provider.is_verified, false)
    const stale = await request('/providers/coverage?address=x&latitude=0&longitude=0', 'GET', undefined, extraToken)
    assert.equal(stale.status, 401)
    assert.equal(stale.body.code, 'session_outdated')
    // Profissional sem telefone é aceito; voltar a tutor sem telefone, não.
    assert.equal((await patch(extra, { phone_number: null, reason })).status, 200)
    assert.equal((await patch(extra, { role: 'customer', reason })).status, 422)
    assert.equal((await patch(extra, { role: 'customer', phone_number: '+5551912340000', reason })).status, 200)
    assert.equal((await pool.query('SELECT is_verified FROM providers WHERE user_id = $1', [extra])).rows[0].is_verified, false)

    // Com atendimento em aberto, o papel não muda (o tutor e o profissional do seed têm um).
    const blocked = await patch(ids.professional, { role: 'customer', phone_number: '+5551912345678', reason })
    assert.equal(blocked.status, 409)
    assert.equal((await pool.query('SELECT role FROM users WHERE id = $1', [ids.professional])).rows[0].role, 'provider')
    assert.equal((await patch(ids.tutor, { role: 'provider', reason })).status, 409)

    const trail = await auditRows(extra)
    const updates = trail.filter(row => row.action === 'user.account.update')
    assert.equal(updates.length, 4)
    assert.equal(updates.every(row => row.actor_id === ids.admin && row.reason === reason), true)
    assert.deepEqual(updates[0].changes.name, { from: 'Rafa Tutor', to: 'Rafaela Souza' })
    assert.deepEqual(updates[1].changes.role, { from: 'customer', to: 'provider' })
    assert.equal(updates[1].changes.provider_created, true)
    assert.equal(updates[3].changes.provider_unverified, true)
})
