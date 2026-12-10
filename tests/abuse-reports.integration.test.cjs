// Ticket 067 (épico 060, D07): denúncias de tutores e profissionais, fila e decisões da equipe.
// Roda num banco descartável criado no PostgreSQL local, com TODAS as migrations aplicadas e a
// API montada em processo numa porta efêmera. Não toca em mygroomer_dev nem na API em :3000.
require('dotenv').config({ quiet: true })
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID, randomBytes } = require('node:crypto')
const { readdirSync, readFileSync } = require('node:fs')
const path = require('node:path')
const { Pool } = require('pg')

const migrationsDir = path.resolve(__dirname, '../migrations')
const target = '035_abuse_reports.sql'
const scratchName = `mygroomer_m067_${randomBytes(4).toString('hex')}`

const ids = {
    tutor: randomUUID(), otherTutor: randomUUID(), professional: randomUUID(), otherProfessional: randomUUID(),
    admin: randomUUID(), provider: randomUUID(), otherProvider: randomUUID(), service: randomUUID(), offer: randomUUID(),
    pet: randomUUID(), booking: randomUUID(),
}
const tag = ids.tutor.slice(0, 8)

// PNG 1x1 válido: as fotos passam pelas mesmas conferências da galeria do perfil.
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const PNG = Buffer.from(PNG_BASE64, 'base64')
const photo = (name = 'evidencia.png') => ({ name, mime_type: 'image/png', size: PNG.length, base64: PNG_BASE64 })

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
    const type = response.headers.get('content-type') ?? ''
    if (type.startsWith('image/')) return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()), type }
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

const reportAudit = async reportId => (await pool.query(
    "SELECT action, reason, actor_id, changes FROM admin_audit_log WHERE target_type = 'abuse_report' AND target_id = $1 ORDER BY created_at, id",
    [reportId],
)).rows
const reportRow = async reportId => (await pool.query('SELECT * FROM abuse_reports WHERE id = $1', [reportId])).rows[0]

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

    // Todas as migrations, inclusive as posteriores à 035 (o middleware lê `users.suspended_at`).
    const files = readdirSync(migrationsDir).filter(name => /^\d+.*\.sql$/.test(name)).sort()
    assert.ok(files.includes(target))
    for (const name of files) await applyMigration(name)

    await pool.query(
        `INSERT INTO users(id, name, email, password, role, email_verified_at) VALUES
         ($1,'Tutora Bia','bia-${tag}@mygroomer.test','x','customer',NOW()),
         ($2,'Tutor Davi','davi-${tag}@mygroomer.test','x','customer',NOW()),
         ($3,'Groomer Caio','caio-${tag}@mygroomer.test','x','provider',NOW()),
         ($4,'Groomer Elis','elis-${tag}@mygroomer.test','x','provider',NOW()),
         ($5,'Equipe Ana','ana-${tag}@mygroomer.test','x','admin',NOW())`,
        [ids.tutor, ids.otherTutor, ids.professional, ids.otherProfessional, ids.admin],
    )
    await pool.query(
        `INSERT INTO providers(id, user_id, is_verified, travel_gap_minutes, manual_fit) VALUES
         ($1,$2,true,30,false), ($3,$4,false,30,false)`,
        [ids.provider, ids.professional, ids.otherProvider, ids.otherProfessional],
    )
    await pool.query(`INSERT INTO services(id, name, is_active) VALUES ($1, 'Banho ${tag}', true)`, [ids.service])
    await pool.query(
        'INSERT INTO provider_services(id, provider_id, service_id, price, is_active) VALUES ($1,$2,$3,80,true)',
        [ids.offer, ids.provider, ids.service],
    )
    await pool.query(
        "INSERT INTO pets(id, owner_id, name, species, breed, size, age_years) VALUES ($1,$2,'Thor','dog','Vira-lata','medium',4)",
        [ids.pet, ids.tutor],
    )
    await pool.query(
        `INSERT INTO bookings(id, customer_id, provider_service_id, pet_id, scheduled_at, booking_status, duration_minutes, service_price)
         VALUES ($1,$2,$3,$4,NOW() - interval '2 days','completed',60,80)`,
        [ids.booking, ids.tutor, ids.offer, ids.pet],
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

test('migration 035 keeps text and photos as filed and accepts a single decision', async () => {
    const { rows: [report] } = await pool.query(
        `INSERT INTO abuse_reports(reporter_id, target_type, booking_id, reported_user_id, category, description)
         VALUES ($1,'booking',$2,$3,'conduct','Relato direto no banco para a regra de preservação.') RETURNING id`,
        [ids.tutor, ids.booking, ids.professional],
    )
    await pool.query(
        "INSERT INTO abuse_report_photos(report_id, position, mime_type, size_bytes, content) VALUES ($1,0,'image/png',$2,$3)",
        [report.id, PNG.length, PNG],
    )
    const blocked = { code: '55000' }
    await assert.rejects(pool.query("UPDATE abuse_reports SET description = 'trocado' WHERE id = $1", [report.id]), blocked)
    await assert.rejects(pool.query("UPDATE abuse_reports SET category = 'other' WHERE id = $1", [report.id]), blocked)
    await assert.rejects(pool.query('DELETE FROM abuse_reports WHERE id = $1', [report.id]), blocked)
    await assert.rejects(pool.query("UPDATE abuse_report_photos SET mime_type = 'image/jpeg' WHERE report_id = $1", [report.id]), blocked)
    await assert.rejects(pool.query('DELETE FROM abuse_report_photos WHERE report_id = $1', [report.id]), blocked)
    // Decisão sem motivo fere o CHECK; decisão completa passa uma vez; a segunda é recusada.
    await assert.rejects(pool.query("UPDATE abuse_reports SET status = 'archived' WHERE id = $1", [report.id]))
    await pool.query(
        "UPDATE abuse_reports SET status = 'archived', decision_reason = 'Teste de banco', decided_by = $2, decided_at = now() WHERE id = $1",
        [report.id, ids.admin],
    )
    await assert.rejects(pool.query("UPDATE abuse_reports SET status = 'concluded' WHERE id = $1", [report.id]), blocked)
    await assert.rejects(pool.query("UPDATE abuse_reports SET decision_reason = 'Outro motivo' WHERE id = $1", [report.id]), blocked)
    // Conta e atendimento denunciados não podem ser apagados levando a denúncia junto.
    await assert.rejects(pool.query('DELETE FROM bookings WHERE id = $1', [ids.booking]))
    // Ninguém denuncia a si mesmo.
    await assert.rejects(pool.query(
        "INSERT INTO abuse_reports(reporter_id, target_type, reported_user_id, category, description) VALUES ($1,'account',$1,'other','Relato de teste')",
        [ids.tutor],
    ))
    // Limpa a linha de teste para a fila da API começar vazia (TRUNCATE é o caminho do reset de e2e).
    await pool.query('TRUNCATE abuse_report_photos, abuse_reports')
})

test('tutor and professional report, the team triages, decides and suspends with an audit trail', async () => {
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
    tokens.otherTutor = generateJwtToken({ id: ids.otherTutor, role: 'customer' })
    tokens.professional = generateJwtToken({ id: ids.professional, role: 'provider' })
    tokens.otherProfessional = generateJwtToken({ id: ids.otherProfessional, role: 'provider' })
    tokens.admin = generateJwtToken({ id: ids.admin, role: 'admin' })

    const bookingReport = {
        target_type: 'booking', booking_id: ids.booking, category: 'conduct',
        description: 'O profissional chegou atrasado e foi grosseiro durante o banho.', photos: [photo()],
    }

    // Quem pode denunciar: sem token 401; admin não denuncia (403).
    assert.equal((await request('/reports', 'POST', bookingReport)).status, 401)
    assert.equal((await request('/reports', 'POST', bookingReport, tokens.admin)).status, 403)

    // AC-02: categoria e texto obrigatórios; fotos conferidas como na galeria; alvo coerente.
    const invalid = [
        { ...bookingReport, category: undefined },
        { ...bookingReport, category: 'spam' },
        { ...bookingReport, description: 'curto' },
        { ...bookingReport, description: '   ' },
        { ...bookingReport, photos: [photo('a.png'), photo('b.png'), photo('c.png'), photo('d.png')] },
        { ...bookingReport, photos: [{ ...photo(), base64: 'AAAA', size: 3 }] },
        { ...bookingReport, booking_id: undefined },
        { target_type: 'account', category: 'other', description: 'Sem alvo nenhum informado aqui.' },
        { target_type: 'account', booking_id: ids.booking, provider_id: ids.provider, category: 'other', description: 'Dois alvos ao mesmo tempo.' },
        { ...bookingReport, extra: true },
    ]
    for (const body of invalid) {
        const response = await request('/reports', 'POST', body, tokens.tutor)
        assert.equal(response.status, 400, JSON.stringify(body).slice(0, 120))
    }

    // AC-01: só quem participou do atendimento denuncia por ele (404 sem revelar que existe).
    assert.equal((await request('/reports', 'POST', bookingReport, tokens.otherTutor)).status, 404)
    assert.equal((await request('/reports', 'POST', bookingReport, tokens.otherProfessional)).status, 404)
    assert.equal((await request('/reports', 'POST', { ...bookingReport, booking_id: randomUUID() }, tokens.tutor)).status, 404)
    // Perfil público: profissional inexistente 404; a própria conta 422.
    const profileReport = { target_type: 'account', provider_id: ids.provider, category: 'safety', description: 'Perfil com promessas enganosas sobre o atendimento.' }
    assert.equal((await request('/reports', 'POST', { ...profileReport, provider_id: randomUUID() }, tokens.tutor)).status, 404)
    assert.equal((await request('/reports', 'POST', profileReport, tokens.professional)).status, 422)

    // Tutor denuncia o atendimento com foto; resposta de confirmação sem prazo.
    const first = await request('/reports', 'POST', bookingReport, tokens.tutor)
    assert.equal(first.status, 201, JSON.stringify(first.body))
    assert.match(first.body.message, /equipe/i)
    assert.doesNotMatch(first.body.message, /\d+\s*(hora|dia|h\b)/i, 'confirmação não promete prazo')
    assert.deepEqual(Object.keys(first.body.data).sort(), ['created_at', 'id'])
    const bookingReportId = first.body.data.id

    // Profissional denuncia a conta do tutor pelo mesmo atendimento.
    const second = await request('/reports', 'POST', {
        target_type: 'account', booking_id: ids.booking, category: 'other', description: 'Tutor tentou combinar pagamento por fora do app.',
    }, tokens.professional)
    assert.equal(second.status, 201)
    const accountReportId = second.body.data.id

    // Outro tutor denuncia o profissional pelo perfil público (sem atendimento), por maus-tratos.
    const third = await request('/reports', 'POST', {
        target_type: 'account', provider_id: ids.provider, category: 'mistreatment', description: 'Vi o profissional maltratando um cão em outro atendimento.',
    }, tokens.otherTutor)
    assert.equal(third.status, 201)
    const mistreatmentId = third.body.data.id

    const stored = await reportRow(bookingReportId)
    assert.equal(stored.reported_user_id, ids.professional)
    assert.equal(stored.target_type, 'booking')
    assert.equal((await reportRow(accountReportId)).reported_user_id, ids.tutor)
    assert.equal((await reportRow(mistreatmentId)).booking_id, null)

    // AC-03: a pessoa denunciada (e qualquer não admin) não tem rota para ver denúncias.
    const adminRoutes = [
        ['/admin/reports', 'GET', undefined],
        [`/admin/reports/${bookingReportId}`, 'GET', undefined],
        [`/admin/reports/${bookingReportId}/photos/${randomUUID()}`, 'GET', undefined],
        [`/admin/reports/${bookingReportId}/archive`, 'POST', { reason: 'Motivo de teste' }],
        [`/admin/reports/${bookingReportId}/conclude`, 'POST', { reason: 'Motivo de teste' }],
        [`/admin/reports/${bookingReportId}/suspend`, 'POST', { reason: 'Motivo de teste' }],
    ]
    for (const [route, method, body] of adminRoutes) {
        assert.equal((await request(route, method, body)).status, 401, route)
        assert.equal((await request(route, method, body, tokens.professional)).status, 403, route)
        assert.equal((await request(route, method, body, tokens.tutor)).status, 403, route)
    }
    assert.equal((await request('/reports', 'GET', undefined, tokens.professional)).status, 404)
    assert.equal((await request(`/reports/${bookingReportId}`, 'GET', undefined, tokens.tutor)).status, 404)

    // AC-04: fila das abertas, maus-tratos no topo e depois por data (mais antiga primeiro).
    const queue = await request('/admin/reports', 'GET', undefined, tokens.admin)
    assert.equal(queue.status, 200)
    assert.deepEqual(queue.body.data.items.map(item => item.id), [mistreatmentId, bookingReportId, accountReportId])
    assert.deepEqual(queue.body.data.counts, { open: 3, archived: 0, concluded: 0 })
    const top = queue.body.data.items[0]
    assert.equal(top.category, 'mistreatment')
    assert.equal(top.reporter.name, 'Tutor Davi')
    assert.equal(top.reported.name, 'Groomer Caio')
    assert.equal(top.target_type, 'account')
    assert.ok(top.created_at)
    const listedBooking = queue.body.data.items[1]
    assert.equal(listedBooking.booking.id, ids.booking)
    assert.equal(listedBooking.photo_count, 1)
    // 072: busca por nome de quem denunciou ou de quem foi denunciado, e categoria; total e abas seguem o recorte.
    const byName = await request('/admin/reports?q=caio', 'GET', undefined, tokens.admin)
    assert.equal(byName.status, 200)
    assert.ok(byName.body.data.items.every(item => item.reported.name === 'Groomer Caio' || item.reporter.name === 'Groomer Caio'))
    assert.equal(byName.body.data.total, byName.body.data.items.length)
    assert.ok(byName.body.data.items.some(item => item.id === mistreatmentId))
    const byReporter = await request('/admin/reports?q=davi', 'GET', undefined, tokens.admin)
    assert.ok(byReporter.body.data.items.every(item => item.reporter.name === 'Tutor Davi' || item.reported.name === 'Tutor Davi'))
    const byCategory = await request('/admin/reports?category=mistreatment', 'GET', undefined, tokens.admin)
    assert.deepEqual(byCategory.body.data.items.map(item => item.id), [mistreatmentId])
    assert.deepEqual(byCategory.body.data.counts, { open: 1, archived: 0, concluded: 0 })
    assert.equal(byCategory.body.data.total, 1)
    const none = await request('/admin/reports?q=%25', 'GET', undefined, tokens.admin)
    assert.equal(none.body.data.total, 0, '% é texto, não curinga')
    assert.equal((await request('/admin/reports?category=spam', 'GET', undefined, tokens.admin)).status, 400)
    assert.equal((await request(`/admin/reports?q=${'a'.repeat(121)}`, 'GET', undefined, tokens.admin)).status, 400)
    assert.equal((await request('/admin/reports?status=closed', 'GET', undefined, tokens.admin)).status, 400)
    assert.equal((await request('/admin/reports?foo=1', 'GET', undefined, tokens.admin)).status, 400)

    // AC-05: detalhe com texto, fotos e alvo.
    const detail = await request(`/admin/reports/${bookingReportId}`, 'GET', undefined, tokens.admin)
    assert.equal(detail.status, 200)
    const data = detail.body.data
    assert.equal(data.description, bookingReport.description)
    assert.equal(data.photos.length, 1)
    assert.equal(data.booking.service_name, `Banho ${tag}`)
    assert.equal(data.booking.customer_name, 'Tutora Bia')
    assert.equal(data.booking.provider_name, 'Groomer Caio')
    assert.equal(data.booking.pet_name, 'Thor')
    assert.equal(data.reporter.email, `bia-${tag}@mygroomer.test`)
    assert.equal(data.reported.reports_against, 2)
    assert.equal(data.decision, null)
    const image = await request(`/admin/reports/${bookingReportId}/photos/${data.photos[0].id}`, 'GET', undefined, tokens.admin)
    assert.equal(image.status, 200)
    assert.equal(image.type, 'image/png')
    assert.ok(image.bytes.equals(PNG))
    // Foto de outra denúncia não abre pelo id desta.
    assert.equal((await request(`/admin/reports/${accountReportId}/photos/${data.photos[0].id}`, 'GET', undefined, tokens.admin)).status, 404)
    assert.equal((await request(`/admin/reports/${randomUUID()}`, 'GET', undefined, tokens.admin)).status, 404)

    // AC-06: nenhuma rota edita ou apaga texto e fotos.
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
        assert.equal((await request(`/admin/reports/${bookingReportId}`, method, { description: 'x' }, tokens.admin)).status, 404, method)
        assert.equal((await request(`/reports/${bookingReportId}`, method, { description: 'x' }, tokens.tutor)).status, 404, method)
        assert.equal((await request(`/admin/reports/${bookingReportId}/photos/${data.photos[0].id}`, method, undefined, tokens.admin)).status, 404, method)
    }

    // AC-05/AC-07: motivo obrigatório; suspensão cautelar só por decisão da equipe.
    assert.equal((await request(`/admin/reports/${mistreatmentId}/suspend`, 'POST', {}, tokens.admin)).status, 400)
    assert.equal((await request(`/admin/reports/${mistreatmentId}/suspend`, 'POST', { reason: '  ' }, tokens.admin)).status, 400)
    const proBefore = (await pool.query('SELECT suspended_at FROM users WHERE id = $1', [ids.professional])).rows[0]
    assert.equal(proBefore.suspended_at, null, 'nenhuma suspensão automática ao receber denúncias')

    const suspend = await request(`/admin/reports/${mistreatmentId}/suspend`, 'POST', { reason: 'Suspensão cautelar por relato de maus-tratos.' }, tokens.admin)
    assert.equal(suspend.status, 200, JSON.stringify(suspend.body))
    assert.ok(['sent', 'logged', 'failed'].includes(suspend.body.notice_status))
    assert.equal(suspend.body.data.status, 'open', 'a denúncia continua aberta depois da suspensão cautelar')
    assert.ok(suspend.body.data.reported.suspended_at)
    const proAfter = (await pool.query('SELECT suspended_at, suspension_reason, suspended_by FROM users WHERE id = $1', [ids.professional])).rows[0]
    assert.ok(proAfter.suspended_at)
    assert.equal(proAfter.suspended_by, ids.admin)
    const userAudit = (await pool.query(
        "SELECT action, changes FROM admin_audit_log WHERE target_type = 'user' AND target_id = $1", [ids.professional],
    )).rows
    assert.equal(userAudit.length, 1)
    assert.equal(userAudit[0].action, 'user.account.suspend')
    assert.equal(userAudit[0].changes.source, 'report')
    assert.equal(userAudit[0].changes.report_id, mistreatmentId)
    // Sessão da conta suspensa é cortada (regra do 065).
    assert.equal((await request('/reports', 'POST', profileReport, tokens.professional)).status, 401)
    // Já suspensa: 409 (regra do 065).
    const again = await request(`/admin/reports/${bookingReportId}/suspend`, 'POST', { reason: 'Outra suspensão do mesmo perfil.' }, tokens.admin)
    assert.equal(again.status, 409)

    // Arquivar e concluir com motivo; decisão só uma vez; denúncia tratada não suspende.
    const archive = await request(`/admin/reports/${accountReportId}/archive`, 'POST', { reason: 'Sem elementos para apurar.' }, tokens.admin)
    assert.equal(archive.status, 200)
    assert.equal(archive.body.data.status, 'archived')
    assert.equal(archive.body.data.decision.reason, 'Sem elementos para apurar.')
    assert.equal(archive.body.data.decision.decided_by_name, 'Equipe Ana')
    assert.equal((await request(`/admin/reports/${accountReportId}/conclude`, 'POST', { reason: 'Mudando de ideia.' }, tokens.admin)).status, 409)
    assert.equal((await request(`/admin/reports/${accountReportId}/suspend`, 'POST', { reason: 'Suspender depois de arquivar.' }, tokens.admin)).status, 409)
    assert.equal((await request(`/admin/reports/${randomUUID()}/archive`, 'POST', { reason: 'Inexistente aqui.' }, tokens.admin)).status, 404)

    const conclude = await request(`/admin/reports/${mistreatmentId}/conclude`, 'POST', { reason: 'Caso apurado e comunicado às autoridades.' }, tokens.admin)
    assert.equal(conclude.status, 200)
    assert.equal(conclude.body.data.status, 'concluded')

    // AC-07: cada decisão no rastro do alvo `abuse_report`, com autor e motivo.
    assert.deepEqual((await reportAudit(mistreatmentId)).map(row => row.action), ['report.abuse.suspend_account', 'report.abuse.conclude'])
    assert.deepEqual((await reportAudit(accountReportId)).map(row => [row.action, row.reason, row.actor_id]), [
        ['report.abuse.archive', 'Sem elementos para apurar.', ids.admin],
    ])
    assert.deepEqual((await reportAudit(bookingReportId)), [], 'suspensão recusada não grava')
    assert.equal(conclude.body.data.history.length, 2)

    // Filas por situação e contagens.
    const closed = await request('/admin/reports?status=concluded', 'GET', undefined, tokens.admin)
    assert.deepEqual(closed.body.data.items.map(item => item.id), [mistreatmentId])
    assert.deepEqual(closed.body.data.counts, { open: 1, archived: 1, concluded: 1 })

    // AC-06: texto e fotos continuam como enviados.
    assert.equal((await reportRow(bookingReportId)).description, bookingReport.description)
    const photos = (await pool.query('SELECT content FROM abuse_report_photos WHERE report_id = $1', [bookingReportId])).rows
    assert.equal(photos.length, 1)
    assert.ok(photos[0].content.equals(PNG))
})
