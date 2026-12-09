// Ticket 069 (épico 060): rastro das ações do admin.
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
const target = '029_admin_audit_log.sql'
const scratchName = `mygroomer_t069_${randomBytes(4).toString('hex')}`

const ids = {
    tutor: randomUUID(), professional: randomUUID(), admin: randomUUID(), otherAdmin: randomUUID(), ghostAdmin: randomUUID(),
    provider: randomUUID(), type: randomUUID(), category: randomUUID(), service: randomUUID(), offer: randomUUID(),
    booking: randomUUID(), tutorBooking: randomUUID(), failBooking: randomUUID(),
}
const emails = { professional: `pro-${ids.professional}@mygroomer.test` }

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

const applyMigration = async name => {
    const client = await pool.connect()
    try {
        await client.query(readFileSync(path.join(migrationsDir, name), 'utf8'))
    } finally {
        await client.query('RESET search_path').catch(() => {})
        client.release()
    }
}

const entriesOf = async (targetType, targetId) => (await pool.query(
    'SELECT * FROM admin_audit_log WHERE target_type = $1 AND target_id = $2 ORDER BY created_at, id', [targetType, targetId],
)).rows
const auditCount = async () => (await pool.query('SELECT count(*)::int AS total FROM admin_audit_log')).rows[0].total

const failAuditInserts = async () => {
    await pool.query(`CREATE FUNCTION t069_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 't069 forced audit failure'; END; $$`)
    await pool.query('CREATE TRIGGER t069_fail_audit BEFORE INSERT ON admin_audit_log FOR EACH ROW EXECUTE FUNCTION t069_fail_audit()')
}
const restoreAuditInserts = async () => {
    await pool.query('DROP TRIGGER t069_fail_audit ON admin_audit_log')
    await pool.query('DROP FUNCTION t069_fail_audit()')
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

    await pool.query(
        `INSERT INTO users(id, name, email, password, role, email_verified_at, phone_number) VALUES
         ($1,'Tutora','tutor-${ids.tutor}@mygroomer.test','x','customer',NOW(),NULL),
         ($2,'Groomer Completo','${emails.professional}','x','provider',NOW(),'11987654321'),
         ($3,'Equipe Ana','admin-${ids.admin}@mygroomer.test','x','admin',NOW(),NULL),
         ($4,'Equipe Bruno','admin-${ids.otherAdmin}@mygroomer.test','x','admin',NOW(),NULL),
         ($5,'Equipe Temporária','admin-${ids.ghostAdmin}@mygroomer.test','x','admin',NOW(),NULL)`,
        [ids.tutor, ids.professional, ids.admin, ids.otherAdmin, ids.ghostAdmin],
    )
    await pool.query('INSERT INTO providers(id, user_id, travel_gap_minutes, manual_fit) VALUES ($1,$2,30,false)', [ids.provider, ids.professional])
    await pool.query("INSERT INTO professional_types(id, name, is_active) VALUES ($1, 'Groomer', true)", [ids.type])
    await pool.query('INSERT INTO provider_professional_types(provider_id, professional_type_id) VALUES ($1, $2)', [ids.provider, ids.type])
    await pool.query(
        `INSERT INTO provider_registrations(provider_id, name, email, phone_number, document, experience, certifications, professional_type_ids, status)
         VALUES ($1,'Groomer Completo',$2,'11987654321','52998224725','5 anos','Curso de tosa',ARRAY[$3]::uuid[],'completed')`,
        [ids.provider, emails.professional, ids.type],
    )
    // 062 (D11): o envio para validação exige a foto do documento de identidade.
    await pool.query(
        `INSERT INTO provider_registration_attachments(provider_id, name, mime_type, size, content, kind)
         VALUES ($1, 'rg.png', 'image/png', 4, decode('89504e47', 'hex'), 'identity_document')`,
        [ids.provider],
    )
    await pool.query("INSERT INTO categories(id, name) VALUES ($1, 'T069 Banho')", [ids.category])
    await pool.query("INSERT INTO services(id, name, category_id) VALUES ($1, 'T069 Banho simples', $2)", [ids.service, ids.category])
    await pool.query(
        `INSERT INTO provider_services(id, provider_id, service_id, price, is_active, price_small, price_medium, price_large,
            duration_small_minutes, duration_medium_minutes, duration_large_minutes)
         VALUES ($1,$2,$3,100,true,100,120,140,30,60,90)`,
        [ids.offer, ids.provider, ids.service],
    )
    await pool.query(
        `INSERT INTO bookings(id, customer_id, provider_service_id, scheduled_at, customer_location, booking_status, duration_minutes, service_price)
         VALUES ($1,$4,$5,NOW() + INTERVAL '2 days','Rua das Flores, 123','pending_confirmation',60,100),
                ($2,$4,$5,NOW() + INTERVAL '3 days','Rua das Flores, 123','pending_confirmation',60,100),
                ($3,$4,$5,NOW() + INTERVAL '4 days','Rua das Flores, 123','pending_confirmation',60,100)`,
        [ids.booking, ids.tutorBooking, ids.failBooking, ids.tutor, ids.offer],
    )

    process.env.DATABASE_URL = url.toString()
    const db = require('../dist/config/database.config')
    await db.connectDB()
    const { createApp } = require('../dist/app')
    const { generateJwtToken } = require('../dist/shared/auth/jwt')
    server = await new Promise(resolve => {
        const listening = createApp().listen(0, '127.0.0.1', () => resolve(listening))
    })
    base = `http://127.0.0.1:${server.address().port}/api/v1`
    tokens.tutor = generateJwtToken({ id: ids.tutor, role: 'customer' })
    tokens.professional = generateJwtToken({ id: ids.professional, role: 'provider' })
    tokens.admin = generateJwtToken({ id: ids.admin, role: 'admin' })
    tokens.otherAdmin = generateJwtToken({ id: ids.otherAdmin, role: 'admin' })
    tokens.ghostAdmin = generateJwtToken({ id: ids.ghostAdmin, role: 'admin' })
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

test('catalog writes by the admin are recorded with the action, and a failed write records nothing', async () => {
    const stamp = randomUUID().slice(0, 8)
    const created = await request('/categories', 'POST', { name: `T069 categoria ${stamp}`, description: 'Temporária' }, tokens.admin)
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const categoryId = created.body.data.id
    let entries = await entriesOf('category', categoryId)
    assert.equal(entries.length, 1)
    assert.equal(entries[0].action, 'catalog.category.create')
    assert.equal(entries[0].actor_id, ids.admin)
    assert.equal(entries[0].actor_name, 'Equipe Ana')
    assert.equal(entries[0].kind, 'write')
    assert.equal(entries[0].reason, null)
    assert.deepEqual(entries[0].changes, { after: { name: `T069 categoria ${stamp}`, description: 'Temporária', is_active: true } })

    // Renomear, desativar e ativar: ação própria para a troca só de `is_active`.
    assert.equal((await request(`/categories/${categoryId}`, 'PATCH', { name: `T069 renomeada ${stamp}` }, tokens.admin)).status, 200)
    assert.equal((await request(`/categories/${categoryId}`, 'PATCH', { is_active: false }, tokens.otherAdmin)).status, 200)
    assert.equal((await request(`/categories/${categoryId}`, 'PATCH', { is_active: true }, tokens.admin)).status, 200)
    entries = await entriesOf('category', categoryId)
    assert.deepEqual(entries.map(entry => entry.action), [
        'catalog.category.create', 'catalog.category.update', 'catalog.category.deactivate', 'catalog.category.activate',
    ])
    assert.deepEqual(entries[1].changes, { name: { from: `T069 categoria ${stamp}`, to: `T069 renomeada ${stamp}` } })
    assert.deepEqual(entries[2].changes, { is_active: { from: true, to: false } })
    assert.equal(entries[2].actor_id, ids.otherAdmin)

    // AC-02: ação que falha (nome duplicado, alvo inexistente, exclusão em uso) não grava nada.
    const total = await auditCount()
    assert.equal((await request('/categories', 'POST', { name: 'T069 Banho' }, tokens.admin)).status, 409)
    assert.equal((await request(`/categories/${categoryId}`, 'PATCH', { name: 'T069 Banho' }, tokens.admin)).status, 409)
    assert.equal((await request(`/categories/${randomUUID()}`, 'PATCH', { name: 'Qualquer' }, tokens.admin)).status, 404)
    assert.equal((await request(`/categories/${ids.category}`, 'DELETE', undefined, tokens.admin)).status, 409)
    assert.equal((await request(`/categories/${categoryId}`, 'PATCH', { name: 'X' }, tokens.tutor)).status, 403)
    assert.equal(await auditCount(), total)

    // Serviço: criar, editar, desativar e excluir.
    const service = await request('/services', 'POST', { name: `T069 serviço ${stamp}`, category_id: categoryId }, tokens.admin)
    assert.equal(service.status, 201, JSON.stringify(service.body))
    const serviceId = service.body.data.id
    assert.equal((await request(`/services/${serviceId}`, 'PATCH', { description: 'Nova descrição' }, tokens.admin)).status, 200)
    assert.equal((await request(`/services/${serviceId}`, 'PATCH', { is_active: false }, tokens.admin)).status, 200)
    assert.equal((await request(`/services/${serviceId}`, 'DELETE', undefined, tokens.admin)).status, 200)
    const serviceEntries = await entriesOf('service', serviceId)
    assert.deepEqual(serviceEntries.map(entry => entry.action), [
        'catalog.service.create', 'catalog.service.update', 'catalog.service.deactivate', 'catalog.service.delete',
    ])
    assert.equal(serviceEntries[0].changes.after.category_id, categoryId)
    assert.deepEqual(serviceEntries[1].changes, { description: { from: null, to: 'Nova descrição' } })
    assert.equal(serviceEntries[3].changes.before.name, `T069 serviço ${stamp}`)
    assert.equal((await request(`/services/${ids.service}`, 'DELETE', undefined, tokens.admin)).status, 409)
    assert.equal((await entriesOf('service', ids.service)).length, 0)

    // Excluir a categoria vazia.
    assert.equal((await request(`/categories/${categoryId}`, 'DELETE', undefined, tokens.admin)).status, 200)
    entries = await entriesOf('category', categoryId)
    assert.equal(entries.at(-1).action, 'catalog.category.delete')
    assert.equal(entries.at(-1).changes.before.name, `T069 renomeada ${stamp}`)
})

test('professional type writes are recorded', async () => {
    const stamp = randomUUID().slice(0, 8)
    const created = await request('/professional-types', 'POST', { name: `T069 Adestrador ${stamp}` }, tokens.admin)
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const typeId = created.body.data.id
    assert.equal((await request(`/professional-types/${typeId}`, 'PATCH', { name: `T069 Adestrador(a) ${stamp}` }, tokens.admin)).status, 200)
    assert.equal((await request(`/professional-types/${typeId}`, 'PATCH', { is_active: false }, tokens.admin)).status, 200)
    assert.equal((await request(`/professional-types/${ids.type}`, 'DELETE', undefined, tokens.admin)).status, 409)
    assert.equal((await request(`/professional-types/${typeId}`, 'DELETE', undefined, tokens.admin)).status, 200)
    const entries = await entriesOf('professional_type', typeId)
    assert.deepEqual(entries.map(entry => entry.action), [
        'professional_type.create', 'professional_type.update', 'professional_type.deactivate', 'professional_type.delete',
    ])
    assert.deepEqual(entries[0].changes, { after: { name: `T069 Adestrador ${stamp}`, is_active: true } })
    assert.equal((await entriesOf('professional_type', ids.type)).length, 0)
})

test('verification decisions and admin booking status changes are recorded; tutor changes are not', async () => {
    const sent = await request('/providers/me/verification-request', 'POST', undefined, tokens.professional)
    assert.equal(sent.status, 201, JSON.stringify(sent.body))
    const [first] = (await pool.query('SELECT id FROM provider_verification_requests WHERE provider_id = $1', [ids.provider])).rows
    const returned = await request(`/admin/provider-verifications/${first.id}/return`, 'POST', { reason: 'Documento ilegível' }, tokens.admin)
    assert.equal(returned.status, 200, JSON.stringify(returned.body))
    const [returnEntry] = await entriesOf('provider_verification_request', first.id)
    assert.equal(returnEntry.action, 'verification.return')
    assert.equal(returnEntry.reason, 'Documento ilegível')
    assert.equal(returnEntry.changes.provider_id, ids.provider)
    assert.deepEqual(returnEntry.changes.status, { from: 'pending', to: 'changes_requested' })

    await pool.query("UPDATE provider_registrations SET status = 'completed' WHERE provider_id = $1", [ids.provider])
    assert.equal((await request('/providers/me/verification-request', 'POST', undefined, tokens.professional)).status, 201)
    const second = (await pool.query(
        "SELECT id FROM provider_verification_requests WHERE provider_id = $1 AND status = 'pending'", [ids.provider],
    )).rows[0]
    assert.equal((await request(`/admin/provider-verifications/${second.id}/approve`, 'POST', undefined, tokens.otherAdmin)).status, 200)
    const [approveEntry] = await entriesOf('provider_verification_request', second.id)
    assert.equal(approveEntry.action, 'verification.approve')
    assert.equal(approveEntry.actor_id, ids.otherAdmin)
    assert.equal(approveEntry.reason, null)
    // Decisão repetida falha (409) e não grava.
    assert.equal((await request(`/admin/provider-verifications/${second.id}/approve`, 'POST', undefined, tokens.admin)).status, 409)
    assert.equal((await entriesOf('provider_verification_request', second.id)).length, 1)

    // D10: troca de status pelo admin, só pela API, grava no rastro.
    const confirmed = await request(`/bookings/${ids.booking}/status`, 'PATCH', { booking_status: 'confirmed' }, tokens.admin)
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body))
    assert.equal(confirmed.body.data.booking_status, 'confirmed')
    const [bookingEntry] = await entriesOf('booking', ids.booking)
    assert.equal(bookingEntry.action, 'booking.status.change')
    assert.deepEqual(bookingEntry.changes, { booking_status: { from: 'pending_confirmation', to: 'confirmed' } })
    // Transição inválida: nada gravado.
    assert.equal((await request(`/bookings/${ids.booking}/status`, 'PATCH', { booking_status: 'completed' }, tokens.admin)).status, 400)
    assert.equal((await entriesOf('booking', ids.booking)).length, 1)
    // Tutor cancelando o próprio atendimento não é ação de admin.
    assert.equal((await request(`/bookings/${ids.tutorBooking}/status`, 'PATCH', { booking_status: 'cancelled' }, tokens.tutor)).status, 200)
    assert.equal((await entriesOf('booking', ids.tutorBooking)).length, 0)
})

test('a failed audit insert rolls back the admin action', async () => {
    const before = (await pool.query("SELECT name, is_active FROM categories WHERE id = $1", [ids.category])).rows[0]
    const total = await auditCount()
    await failAuditInserts()
    try {
        assert.equal((await request(`/categories/${ids.category}`, 'PATCH', { name: 'T069 não deve ficar' }, tokens.admin)).status, 500)
        assert.equal((await request('/categories', 'POST', { name: 'T069 categoria fantasma' }, tokens.admin)).status, 500)
        assert.equal((await request(`/professional-types/${ids.type}`, 'PATCH', { is_active: false }, tokens.admin)).status, 500)
        assert.equal((await request(`/bookings/${ids.failBooking}/status`, 'PATCH', { booking_status: 'confirmed' }, tokens.admin)).status, 500)
    } finally {
        await restoreAuditInserts()
    }
    assert.deepEqual((await pool.query("SELECT name, is_active FROM categories WHERE id = $1", [ids.category])).rows[0], before)
    assert.equal((await pool.query("SELECT count(*)::int AS total FROM categories WHERE name = 'T069 categoria fantasma'")).rows[0].total, 0)
    assert.equal((await pool.query('SELECT is_active FROM professional_types WHERE id = $1', [ids.type])).rows[0].is_active, true)
    assert.equal((await pool.query('SELECT booking_status FROM bookings WHERE id = $1', [ids.failBooking])).rows[0].booking_status, 'pending_confirmation')
    assert.equal(await auditCount(), total)

    // Verificação: pedido devolvido continua pendente quando o rastro falha.
    await pool.query('DELETE FROM provider_verification_requests WHERE provider_id = $1 AND status = $2', [ids.provider, 'pending'])
    await pool.query('UPDATE providers SET is_verified = false WHERE id = $1', [ids.provider])
    const [pending] = (await pool.query(
        "INSERT INTO provider_verification_requests(provider_id, submitted_by) VALUES ($1,$2) RETURNING id", [ids.provider, ids.professional],
    )).rows
    await failAuditInserts()
    try {
        assert.equal((await request(`/admin/provider-verifications/${pending.id}/approve`, 'POST', undefined, tokens.admin)).status, 500)
    } finally {
        await restoreAuditInserts()
    }
    assert.equal((await pool.query('SELECT status FROM provider_verification_requests WHERE id = $1', [pending.id])).rows[0].status, 'pending')
    assert.equal((await pool.query('SELECT is_verified FROM providers WHERE id = $1', [ids.provider])).rows[0].is_verified, false)
})

test('GET /admin/audit-log lists newest first with filters and pagination, only for admins', async () => {
    assert.equal((await request('/admin/audit-log')).status, 401)
    assert.equal((await request('/admin/audit-log', 'GET', undefined, tokens.tutor)).status, 403)
    assert.equal((await request('/admin/audit-log', 'GET', undefined, tokens.professional)).status, 403)

    const all = await request('/admin/audit-log?page_size=100', 'GET', undefined, tokens.admin)
    assert.equal(all.status, 200, JSON.stringify(all.body))
    const total = await auditCount()
    assert.equal(all.body.data.total, total)
    assert.equal(all.body.data.page, 1)
    assert.equal(all.body.data.page_size, 100)
    assert.equal(all.body.data.items.length, total)
    const stamps = all.body.data.items.map(item => Date.parse(item.created_at))
    assert.deepEqual(stamps, [...stamps].sort((a, b) => b - a))
    const item = all.body.data.items.find(entry => entry.target_id === ids.booking)
    assert.deepEqual(Object.keys(item).sort(), [
        'action', 'actor_id', 'actor_name', 'changes', 'created_at', 'id', 'kind', 'reason', 'target_id', 'target_type',
    ])
    assert.equal(item.actor_name, 'Equipe Ana')

    // Filtro por alvo e por autor.
    const byTarget = await request(`/admin/audit-log?target_type=booking&target_id=${ids.booking}`, 'GET', undefined, tokens.admin)
    assert.equal(byTarget.body.data.total, 1)
    assert.equal(byTarget.body.data.items[0].action, 'booking.status.change')
    const byActor = await request(`/admin/audit-log?actor_id=${ids.otherAdmin}`, 'GET', undefined, tokens.admin)
    assert.ok(byActor.body.data.total >= 2)
    assert.ok(byActor.body.data.items.every(entry => entry.actor_id === ids.otherAdmin && entry.actor_name === 'Equipe Bruno'))
    const byType = await request('/admin/audit-log?target_type=professional_type', 'GET', undefined, tokens.admin)
    assert.ok(byType.body.data.items.every(entry => entry.target_type === 'professional_type'))

    // Paginação: páginas sem sobreposição, na mesma ordem da lista completa.
    const first = await request('/admin/audit-log?page=1&page_size=2', 'GET', undefined, tokens.admin)
    const second = await request('/admin/audit-log?page=2&page_size=2', 'GET', undefined, tokens.admin)
    assert.equal(first.body.data.items.length, 2)
    assert.deepEqual(
        [...first.body.data.items, ...second.body.data.items].map(entry => entry.id),
        all.body.data.items.slice(0, 4).map(entry => entry.id),
    )
    const beyond = await request('/admin/audit-log?page=999', 'GET', undefined, tokens.admin)
    assert.equal(beyond.status, 200)
    assert.deepEqual(beyond.body.data.items, [])
    assert.equal((await request('/admin/audit-log', 'GET', undefined, tokens.admin)).body.data.page_size, 20)

    // Parâmetros inválidos: 400.
    for (const query of ['page_size=101', 'page=0', 'actor_id=abc', 'target_type=Booking', 'extra=1']) {
        assert.equal((await request(`/admin/audit-log?${query}`, 'GET', undefined, tokens.admin)).status, 400, query)
    }
})

test('the audit log cannot be edited or deleted (AC-05)', async () => {
    const [entry] = (await pool.query('SELECT id FROM admin_audit_log ORDER BY created_at LIMIT 1')).rows
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        assert.equal((await request('/admin/audit-log', method, {}, tokens.admin)).status, 404, method)
        assert.equal((await request(`/admin/audit-log/${entry.id}`, method, { reason: 'x' }, tokens.admin)).status, 404, method)
    }
    await assert.rejects(pool.query("UPDATE admin_audit_log SET reason = 'alterado' WHERE id = $1", [entry.id]), { code: '55000' })
    await assert.rejects(pool.query('DELETE FROM admin_audit_log WHERE id = $1', [entry.id]), { code: '55000' })
    await assert.rejects(pool.query('UPDATE admin_audit_log SET actor_id = NULL, actor_name = $2 WHERE id = $1', [entry.id, 'Outro']), { code: '55000' })
    await assert.rejects(pool.query(
        "INSERT INTO admin_audit_log(actor_id, actor_name, action, target_type, target_id, kind) VALUES ($1,'x','Sem formato','booking','1','write')",
        [ids.admin],
    ))
    await assert.rejects(pool.query(
        "INSERT INTO admin_audit_log(actor_id, actor_name, action, target_type, target_id, kind) VALUES ($1,'x','booking.status.change','booking','1','delete')",
        [ids.admin],
    ))

    // Excluir a conta do autor mantém a entrada, com o nome guardado.
    const created = await request('/categories', 'POST', { name: `T069 autor removido ${randomUUID().slice(0, 8)}` }, tokens.ghostAdmin)
    assert.equal(created.status, 201)
    await pool.query('DELETE FROM users WHERE id = $1', [ids.ghostAdmin])
    const [kept] = await entriesOf('category', created.body.data.id)
    assert.equal(kept.actor_id, null)
    assert.equal(kept.actor_name, 'Equipe Temporária')
    const listed = await request(`/admin/audit-log?target_type=category&target_id=${created.body.data.id}`, 'GET', undefined, tokens.admin)
    assert.equal(listed.body.data.items[0].actor_name, 'Equipe Temporária')
})
