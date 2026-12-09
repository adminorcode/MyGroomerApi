// Plano 058: pedido de validação do cadastro profissional e decisão da equipe.
// Ticket 062 (épico 060): foto do RG/CNH obrigatória para enviar (D11), certificações opcionais (D13),
// galeria sem mínimo (D12), detalhe do pedido, anexo só para admin com leitura no rastro (D04),
// decisões no rastro (AC-10) e decisão concorrente (AC-09).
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
const target = '026_provider_verification_requests.sql'
// As decisões gravam no rastro do admin (ticket 069), então o banco precisa da 029 também (e das seguintes).
const auditTarget = '029_admin_audit_log.sql'
// 062: `kind` dos anexos do cadastro (foto do documento).
const identityTarget = '030_provider_identity_document.sql'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lK0AAAAASUVORK5CYII=', 'base64')
const identityFile = { name: 'rg-frente.png', mime_type: 'image/png', size: png.length, base64: png.toString('base64'), kind: 'identity_document' }
const IDENTITY_MISSING = 'Envie a foto do RG ou da CNH no cadastro antes de enviar para validação.'
const scratchName = `mygroomer_m058_${randomBytes(4).toString('hex')}`

const ids = {
    tutor: randomUUID(), professional: randomUUID(), drafter: randomUUID(), newcomer: randomUUID(), admin: randomUUID(),
    provider: randomUUID(), draftProvider: randomUUID(), newProvider: randomUUID(), type: randomUUID(), otherType: randomUUID(),
}
const emails = {
    professional: `pro-${ids.professional}@mygroomer.test`,
}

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

const requestsOf = async providerId => (await pool.query(
    'SELECT * FROM provider_verification_requests WHERE provider_id = $1 ORDER BY submitted_at, id', [providerId],
)).rows
const auditOf = async targetId => (await pool.query(
    'SELECT actor_id, actor_name, action, target_type, target_id, reason, changes, kind FROM admin_audit_log WHERE target_id = $1 ORDER BY created_at, id', [targetId],
)).rows
const raw = async (route, token) => {
    const response = await fetch(base + route, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(15000) })
    return { status: response.status, headers: response.headers, bytes: Buffer.from(await response.arrayBuffer()) }
}
const isVerified = async providerId => (await pool.query('SELECT is_verified FROM providers WHERE id = $1', [providerId])).rows[0].is_verified
const registrationStatus = async providerId => (await pool.query(
    'SELECT status FROM provider_registrations WHERE provider_id = $1', [providerId],
)).rows[0]?.status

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
    assert.ok(files.includes(auditTarget))
    assert.ok(files.includes(identityTarget))
    // Onda 2 do épico: aplica todas as migrations (o `authenticate` lê colunas de migrations posteriores).
    // A API em processo lê colunas de migrations posteriores (ex.: 032, situação da conta no middleware do 065).
    for (const name of files) await applyMigration(name)

    await pool.query(
        `INSERT INTO users(id, name, email, password, role, email_verified_at, phone_number) VALUES
         ($1,'Tutora','tutor-${ids.tutor}@mygroomer.test','x','customer',NOW(),NULL),
         ($2,'Groomer Completo','${emails.professional}','x','provider',NOW(),'11987654321'),
         ($3,'Groomer Rascunho','draft-${ids.drafter}@mygroomer.test','x','provider',NOW(),NULL),
         ($4,'Groomer Novo','new-${ids.newcomer}@mygroomer.test','x','provider',NOW(),NULL),
         ($5,'Equipe','admin-${ids.admin}@mygroomer.test','x','admin',NOW(),NULL)`,
        [ids.tutor, ids.professional, ids.drafter, ids.newcomer, ids.admin],
    )
    await pool.query(
        `INSERT INTO providers(id, user_id, travel_gap_minutes, manual_fit) VALUES
         ($1,$2,30,false), ($3,$4,30,false), ($5,$6,30,false)`,
        [ids.provider, ids.professional, ids.draftProvider, ids.drafter, ids.newProvider, ids.newcomer],
    )
    await pool.query("INSERT INTO professional_types(id, name, is_active) VALUES ($1, 'Groomer', true)", [ids.type])
    await pool.query("INSERT INTO professional_types(id, name, is_active) VALUES ($1, 'Passeador', true)", [ids.otherType])
    await pool.query('INSERT INTO provider_professional_types(provider_id, professional_type_id) VALUES ($1, $2)', [ids.provider, ids.type])
    await pool.query(
        `INSERT INTO provider_registrations(provider_id, name, email, phone_number, document, experience, certifications, professional_type_ids, status)
         VALUES ($1,'Groomer Completo',$2,'11987654321','52998224725','5 anos','Curso de tosa',ARRAY[$3]::uuid[],'completed'),
                ($4,'Groomer Rascunho','draft-${ids.drafter}@mygroomer.test','','','','','{}','draft')`,
        [ids.provider, emails.professional, ids.type, ids.draftProvider],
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

test('migration 026 keeps at most one pending request per provider and checks decisions', async () => {
    const [first] = (await pool.query(
        "INSERT INTO provider_verification_requests(provider_id, submitted_by) VALUES ($1,$2) RETURNING id", [ids.newProvider, ids.newcomer],
    )).rows
    await assert.rejects(pool.query("INSERT INTO provider_verification_requests(provider_id) VALUES ($1)", [ids.newProvider]))
    await assert.rejects(pool.query("UPDATE provider_verification_requests SET status = 'changes_requested', decided_at = now() WHERE id = $1", [first.id]))
    await assert.rejects(pool.query("UPDATE provider_verification_requests SET status = 'archived' WHERE id = $1", [first.id]))
    await pool.query('DELETE FROM provider_verification_requests WHERE id = $1', [first.id])
})

test('provider submits for validation and the team approves or returns it', async () => {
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
    tokens.professional = generateJwtToken({ id: ids.professional, role: 'provider' })
    tokens.drafter = generateJwtToken({ id: ids.drafter, role: 'provider' })
    tokens.newcomer = generateJwtToken({ id: ids.newcomer, role: 'provider' })
    tokens.admin = generateJwtToken({ id: ids.admin, role: 'admin' })

    // Sem token, 401; tutor nas rotas do profissional, 403.
    assert.equal((await request('/providers/me/verification-request', 'POST')).status, 401)
    assert.equal((await request('/providers/me/verification')).status, 401)
    assert.equal((await request('/providers/me/verification-request', 'POST', undefined, tokens.tutor)).status, 403)
    assert.equal((await request('/providers/me/verification', 'GET', undefined, tokens.tutor)).status, 403)

    // AC-02: antes do envio.
    const before = await request('/providers/me/verification', 'GET', undefined, tokens.professional)
    assert.equal(before.status, 200)
    assert.deepEqual(before.body.data, { status: 'not_submitted', submitted_at: null, decided_at: null, reason: null })

    // Cadastro incompleto: rascunho ou sem cadastro, 409 em pt-BR e nenhum pedido.
    for (const token of [tokens.drafter, tokens.newcomer]) {
        const incomplete = await request('/providers/me/verification-request', 'POST', undefined, token)
        assert.equal(incomplete.status, 409)
        assert.equal(incomplete.body.message, 'Conclua o cadastro profissional antes de enviar para validação.')
    }
    assert.deepEqual(await requestsOf(ids.draftProvider), [])
    assert.deepEqual(await requestsOf(ids.newProvider), [])

    // 062 AC-01 (D11): cadastro concluído sem a foto do RG/CNH não envia e diz o que falta.
    const noIdentity = await request('/providers/me/verification-request', 'POST', undefined, tokens.professional)
    assert.equal(noIdentity.status, 409)
    assert.equal(noIdentity.body.message, IDENTITY_MISSING)
    assert.deepEqual(await requestsOf(ids.provider), [])

    // 062: a foto do documento é JPG/PNG, uma só; PDF como documento e duas fotos são recusados.
    const baseForm = {
        name: 'Groomer Completo', email: emails.professional, phone_number: '11987654321', document: '52998224725',
        experience: '5 anos', certifications: '', professional_type_ids: [ids.type], mode: 'continue',
    }
    const pdf = Buffer.from('%PDF-1.4\n%%EOF')
    const pdfIdentity = { name: 'rg.pdf', mime_type: 'application/pdf', size: pdf.length, base64: pdf.toString('base64'), kind: 'identity_document' }
    assert.equal((await request('/providers/registration', 'PUT', { ...baseForm, attachments: [pdfIdentity] }, tokens.professional)).status, 400)
    assert.equal((await request('/providers/registration', 'PUT', { ...baseForm, attachments: [identityFile, { ...identityFile, name: 'cnh.png' }] }, tokens.professional)).status, 400)
    assert.equal((await request('/providers/registration', 'PUT', { ...baseForm, attachments: [{ ...identityFile, kind: 'selfie' }] }, tokens.professional)).status, 400)

    // 062 AC-02 (D13): certificações vazias concluem o cadastro; a foto entra como anexo `identity_document`.
    const withIdentity = await request('/providers/registration', 'PUT', { ...baseForm, attachments: [identityFile] }, tokens.professional)
    assert.equal(withIdentity.status, 200, JSON.stringify(withIdentity.body))
    assert.equal(withIdentity.body.data.status, 'completed')
    assert.equal(withIdentity.body.data.certifications, '')
    assert.equal(withIdentity.body.data.attachments.length, 1)
    const savedIdentity = withIdentity.body.data.attachments[0]
    assert.equal(savedIdentity.kind, 'identity_document')
    assert.equal(savedIdentity.base64, undefined)
    // Reenviar o anexo salvo com outro `kind` é recusado (não troca evidência por documento).
    assert.equal((await request('/providers/registration', 'PUT', { ...baseForm, attachments: [{ ...savedIdentity, kind: 'evidence' }] }, tokens.professional)).status, 400)

    // 062 AC-03 (D12): sem nenhuma foto na galeria, o envio segue.
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM provider_gallery_photos WHERE provider_id = $1', [ids.provider])).rows[0].n, 0)

    // AC-01: envio 201 e reenvio 200 com o mesmo pedido.
    const sent = await request('/providers/me/verification-request', 'POST', undefined, tokens.professional)
    assert.equal(sent.status, 201, JSON.stringify(sent.body))
    assert.equal(sent.body.data.status, 'pending')
    assert.ok(sent.body.data.submitted_at)
    assert.equal(sent.body.data.decided_at, null)
    const again = await request('/providers/me/verification-request', 'POST', undefined, tokens.professional)
    assert.equal(again.status, 200)
    assert.deepEqual(again.body.data, sent.body.data)
    const [pending] = await requestsOf(ids.provider)
    assert.equal((await requestsOf(ids.provider)).length, 1)
    assert.equal(pending.submitted_by, ids.professional)
    const pendingView = await request('/providers/me/verification', 'GET', undefined, tokens.professional)
    assert.deepEqual(pendingView.body.data, sent.body.data)

    // AC-03: só admin. Sem token, 401; tutor e profissional, 403.
    const routes = [
        ['/admin/provider-verifications?status=pending', 'GET', undefined],
        [`/admin/provider-verifications/${pending.id}`, 'GET', undefined],
        [`/admin/provider-verifications/${pending.id}/attachments/${savedIdentity.id}`, 'GET', undefined],
        [`/admin/provider-verifications/${pending.id}/approve`, 'POST', undefined],
        [`/admin/provider-verifications/${pending.id}/return`, 'POST', { reason: 'Documento ilegível' }],
    ]
    for (const [route, method, body] of routes) {
        assert.equal((await request(route, method, body)).status, 401, route)
        assert.equal((await request(route, method, body, tokens.tutor)).status, 403, route)
        assert.equal((await request(route, method, body, tokens.professional)).status, 403, route)
    }
    assert.equal((await requestsOf(ids.provider))[0].status, 'pending')

    const queue = await request('/admin/provider-verifications?status=pending', 'GET', undefined, tokens.admin)
    assert.equal(queue.status, 200)
    assert.equal(queue.body.data.length, 1)
    assert.equal(queue.body.data[0].id, pending.id)
    assert.equal(queue.body.data[0].provider_name, 'Groomer Completo')
    assert.equal(queue.body.data[0].provider_email, emails.professional)
    // 062 AC-04: tipo de profissional e quantidade de fotos da galeria em cada item.
    assert.deepEqual(queue.body.data[0].professional_types, ['Groomer'])
    assert.equal(queue.body.data[0].gallery_photo_count, 0)
    assert.equal(queue.body.data[0].has_identity_document, true)
    // Ninguém leu o documento ainda (os 403/401 acima não gravam leitura).
    assert.deepEqual(await auditOf(savedIdentity.id), [])

    // 062 AC-05: detalhe com dados do cadastro, anexos (só metadados), galeria e histórico.
    await pool.query(
        'INSERT INTO provider_gallery_photos(provider_id, mime_type, size, content) VALUES ($1, $2, $3, $4), ($1, $2, $3, $4)',
        [ids.provider, 'image/png', png.length, png],
    )
    const detail = await request(`/admin/provider-verifications/${pending.id}`, 'GET', undefined, tokens.admin)
    assert.equal(detail.status, 200, JSON.stringify(detail.body))
    assert.equal(detail.body.data.request.id, pending.id)
    assert.equal(detail.body.data.request.status, 'pending')
    assert.equal(detail.body.data.request.gallery_photo_count, 2)
    assert.equal(detail.body.data.registration.name, 'Groomer Completo')
    assert.equal(detail.body.data.registration.document, '52998224725')
    assert.equal(detail.body.data.registration.experience, '5 anos')
    assert.equal(detail.body.data.registration.certifications, '')
    assert.deepEqual(detail.body.data.registration.professional_types, ['Groomer'])
    assert.equal(detail.body.data.identity_document.id, savedIdentity.id)
    assert.equal(detail.body.data.identity_document.mime_type, 'image/png')
    assert.equal(detail.body.data.identity_document.base64, undefined)
    assert.equal(detail.body.data.identity_document.content, undefined)
    assert.deepEqual(detail.body.data.evidence, [])
    assert.equal(detail.body.data.gallery.length, 2)
    assert.equal(detail.body.data.gallery_photo_count, 2)
    assert.deepEqual(detail.body.data.history.map(item => item.id), [pending.id])
    assert.equal((await request(`/admin/provider-verifications/${randomUUID()}`, 'GET', undefined, tokens.admin)).status, 404)
    assert.equal((await request('/admin/provider-verifications/abc', 'GET', undefined, tokens.admin)).status, 400)
    // Abrir o detalhe não é abrir o documento: nenhuma leitura gravada.
    assert.deepEqual(await auditOf(savedIdentity.id), [])

    // 062: foto da galeria pela rota da equipe.
    const galleryPhoto = await raw(`/admin/provider-verifications/${pending.id}/gallery/${detail.body.data.gallery[0].id}`, tokens.admin)
    assert.equal(galleryPhoto.status, 200)
    assert.equal(galleryPhoto.headers.get('content-type'), 'image/png')
    assert.ok(galleryPhoto.bytes.equals(png))
    assert.equal((await raw(`/admin/provider-verifications/${pending.id}/gallery/${randomUUID()}`, tokens.admin)).status, 404)
    assert.equal((await raw(`/admin/provider-verifications/${pending.id}/gallery/${detail.body.data.gallery[0].id}`, tokens.professional)).status, 403)

    // 062 AC-06 (D04): só admin abre o documento; cada abertura grava uma leitura no rastro.
    const documentRoute = `/admin/provider-verifications/${pending.id}/attachments/${savedIdentity.id}`
    assert.equal((await raw(documentRoute)).status, 401)
    assert.equal((await raw(documentRoute, tokens.tutor)).status, 403)
    assert.equal((await raw(documentRoute, tokens.professional)).status, 403)
    assert.deepEqual(await auditOf(savedIdentity.id), [])
    const opened = await raw(documentRoute, tokens.admin)
    assert.equal(opened.status, 200)
    assert.equal(opened.headers.get('content-type'), 'image/png')
    assert.equal(opened.headers.get('cache-control'), 'no-store')
    assert.ok(opened.bytes.equals(png))
    await raw(documentRoute, tokens.admin)
    const reads = await auditOf(savedIdentity.id)
    assert.equal(reads.length, 2)
    for (const entry of reads) {
        assert.equal(entry.kind, 'read')
        assert.equal(entry.action, 'verification.attachment.read')
        assert.equal(entry.target_type, 'provider_registration_attachment')
        assert.equal(entry.actor_id, ids.admin)
        assert.equal(entry.actor_name, 'Equipe')
        assert.deepEqual(entry.changes, { request_id: pending.id, provider_id: ids.provider, attachment_kind: 'identity_document', name: 'rg-frente.png' })
    }
    // O rastro do anexo também sai pela rota do 069.
    const trail = await request(`/admin/audit-log?target_type=provider_registration_attachment&target_id=${savedIdentity.id}`, 'GET', undefined, tokens.admin)
    assert.equal(trail.status, 200)
    assert.equal(trail.body.data.items.length, 2)
    // Anexo de outro pedido ou inexistente: 404, sem leitura gravada.
    assert.equal((await raw(`/admin/provider-verifications/${pending.id}/attachments/${randomUUID()}`, tokens.admin)).status, 404)
    assert.equal((await raw(`/admin/provider-verifications/${randomUUID()}/attachments/${savedIdentity.id}`, tokens.admin)).status, 404)
    assert.equal((await auditOf(savedIdentity.id)).length, 2)
    assert.equal((await request('/admin/provider-verifications?status=unknown', 'GET', undefined, tokens.admin)).status, 400)

    // Devolução: motivo obrigatório, até 500 caracteres.
    const returnRoute = `/admin/provider-verifications/${pending.id}/return`
    assert.equal((await request(returnRoute, 'POST', {}, tokens.admin)).status, 400)
    assert.equal((await request(returnRoute, 'POST', { reason: '   ' }, tokens.admin)).status, 400)
    assert.equal((await request(returnRoute, 'POST', { reason: 'a'.repeat(501) }, tokens.admin)).status, 400)
    assert.equal((await requestsOf(ids.provider))[0].status, 'pending')
    assert.equal((await request(`/admin/provider-verifications/${randomUUID()}/approve`, 'POST', undefined, tokens.admin)).status, 404)

    const returned = await request(returnRoute, 'POST', { reason: '  Envie um documento legível.  ' }, tokens.admin)
    assert.equal(returned.status, 200, JSON.stringify(returned.body))
    assert.equal(returned.body.data.status, 'changes_requested')
    assert.equal(returned.body.data.reason, 'Envie um documento legível.')
    assert.equal(returned.body.data.decided_by, ids.admin)
    assert.ok(returned.body.data.decided_at)
    // AC-04: aviso registrado sem envio no modo local.
    assert.equal(returned.body.data.notice_status, 'logged')
    assert.ok(returned.body.data.notice_recorded_at)
    assert.equal(await isVerified(ids.provider), false)
    // A devolução reabre a edição: o cadastro volta a rascunho.
    assert.equal(await registrationStatus(ids.provider), 'draft')
    const registration = await request('/providers/registration', 'GET', undefined, tokens.professional)
    assert.equal(registration.body.data.status, 'draft')
    const returnedView = await request('/providers/me/verification', 'GET', undefined, tokens.professional)
    assert.deepEqual(returnedView.body.data, {
        status: 'changes_requested',
        submitted_at: sent.body.data.submitted_at,
        decided_at: returned.body.data.decided_at,
        reason: 'Envie um documento legível.',
    })

    // Decisão repetida: 409.
    assert.equal((await request(`/admin/provider-verifications/${pending.id}/approve`, 'POST', undefined, tokens.admin)).status, 409)
    assert.equal((await request(returnRoute, 'POST', { reason: 'Outro motivo' }, tokens.admin)).status, 409)

    // Reenvio exige concluir o cadastro de novo; o rascunho segue editável.
    assert.equal((await request('/providers/me/verification-request', 'POST', undefined, tokens.professional)).status, 409)
    const completed = await request('/providers/registration', 'PUT', {
        name: 'Groomer Completo', email: emails.professional, phone_number: '11987654321', document: '52998224725',
        experience: '5 anos com banho e tosa', certifications: 'Curso de tosa', professional_type_ids: [ids.type],
        attachments: [savedIdentity], mode: 'continue',
    }, tokens.professional)
    assert.equal(completed.status, 200, JSON.stringify(completed.body))
    assert.equal(completed.body.data.status, 'completed')
    const resent = await request('/providers/me/verification-request', 'POST', undefined, tokens.professional)
    assert.equal(resent.status, 201)
    assert.equal(resent.body.data.status, 'pending')
    const second = (await requestsOf(ids.provider)).find(row => row.status === 'pending')

    // 062 AC-09: duas decisões ao mesmo tempo; só uma vale, a outra recebe 409.
    const race = await Promise.all([
        request(`/admin/provider-verifications/${second.id}/approve`, 'POST', undefined, tokens.admin),
        request(`/admin/provider-verifications/${second.id}/return`, 'POST', { reason: 'Decisão concorrente' }, tokens.admin),
    ])
    const winner = race.find(item => item.status === 200)
    const loser = race.find(item => item.status === 409)
    assert.ok(winner && loser, JSON.stringify(race.map(item => item.status)))
    assert.equal(loser.body.message, 'Este pedido de validação já foi decidido.')
    assert.equal((await auditOf(second.id)).length, 1)
    if (winner.body.data.status !== 'approved') {
        // A devolução venceu: conclui de novo e reenvia, para seguir com a aprovação.
        const again = await request('/providers/registration', 'PUT', {
            name: 'Groomer Completo', email: emails.professional, phone_number: '11987654321', document: '52998224725',
            experience: '5 anos com banho e tosa', certifications: 'Curso de tosa', professional_type_ids: [ids.type],
            attachments: [savedIdentity], mode: 'continue',
        }, tokens.professional)
        assert.equal(again.status, 200)
        assert.equal((await request('/providers/me/verification-request', 'POST', undefined, tokens.professional)).status, 201)
    }
    const third = (await requestsOf(ids.provider)).find(row => row.status === 'pending')
    const approvedId = winner.body.data.status === 'approved' ? second.id : third.id
    const resentAt = winner.body.data.status === 'approved' ? resent.body.data.submitted_at : third.submitted_at.toISOString()

    // Aprovação: marca is_verified e registra o aviso.
    const approved = winner.body.data.status === 'approved'
        ? winner
        : await request(`/admin/provider-verifications/${approvedId}/approve`, 'POST', undefined, tokens.admin)
    assert.equal(approved.status, 200, JSON.stringify(approved.body))
    assert.equal(approved.body.data.status, 'approved')
    assert.equal(approved.body.data.reason, null)
    assert.equal(approved.body.data.notice_status, 'logged')
    assert.equal(await isVerified(ids.provider), true)
    assert.equal(await registrationStatus(ids.provider), 'completed')
    const approvedView = await request('/providers/me/verification', 'GET', undefined, tokens.professional)
    assert.deepEqual(approvedView.body.data, {
        status: 'approved', submitted_at: resentAt, decided_at: approved.body.data.decided_at, reason: null,
    })
    assert.equal((await request(`/admin/provider-verifications/${approvedId}/approve`, 'POST', undefined, tokens.admin)).status, 409)

    // Já aprovado: reenvio responde 200 com a aprovação, sem novo pedido.
    const afterApproval = await request('/providers/me/verification-request', 'POST', undefined, tokens.professional)
    assert.equal(afterApproval.status, 200)
    assert.deepEqual(afterApproval.body.data, approvedView.body.data)
    const total = winner.body.data.status === 'approved' ? 2 : 3
    assert.equal((await requestsOf(ids.provider)).length, total)

    // AC-05: histórico com autor, data e motivo, sem linhas apagadas.
    const history = await request(`/admin/provider-verifications?provider_id=${ids.provider}`, 'GET', undefined, tokens.admin)
    assert.equal(history.status, 200)
    assert.equal(history.body.data[0].status, 'approved')
    assert.equal(history.body.data.at(-1).status, 'changes_requested')
    assert.equal(history.body.data.length, total)
    for (const item of history.body.data) {
        assert.equal(item.submitted_by, ids.professional)
        assert.equal(item.decided_by, ids.admin)
        assert.ok(item.submitted_at && item.decided_at)
        assert.equal(item.notice_status, 'logged')
    }
    assert.equal(history.body.data.at(-1).reason, 'Envie um documento legível.')
    // 062: o histórico traz o nome de quem decidiu.
    assert.ok(history.body.data.every(item => item.decided_by_name === 'Equipe'))
    // 062 AC-10: aprovar e devolver gravam no rastro do 069 (além do histórico do 058).
    const firstTrail = await auditOf(pending.id)
    assert.equal(firstTrail.length, 1)
    assert.equal(firstTrail[0].action, 'verification.return')
    assert.equal(firstTrail[0].kind, 'write')
    assert.equal(firstTrail[0].reason, 'Envie um documento legível.')
    const approvalTrail = await auditOf(approvedId)
    assert.equal(approvalTrail.at(-1).action, 'verification.approve')
    assert.equal(approvalTrail.at(-1).actor_id, ids.admin)
    // O detalhe de um pedido decidido mostra o histórico completo do profissional.
    const decidedDetail = await request(`/admin/provider-verifications/${approvedId}`, 'GET', undefined, tokens.admin)
    assert.equal(decidedDetail.status, 200)
    assert.equal(decidedDetail.body.data.history.length, total)
    assert.deepEqual((await request('/admin/provider-verifications?status=pending', 'GET', undefined, tokens.admin)).body.data, [])
})

test('decision notice texts promise no deadline and escape the reason', () => {
    const { providerVerificationDecisionEmail } = require('../dist/integrations/email/email')
    const approved = providerVerificationDecisionEmail('Ana', 'approved', null)
    assert.equal(approved.subject, 'Seu cadastro foi aprovado')
    const returned = providerVerificationDecisionEmail('Ana', 'changes_requested', 'Foto <b>escura</b>')
    assert.equal(returned.subject, 'Seu cadastro precisa de ajustes')
    assert.ok(returned.html.includes('Foto &lt;b&gt;escura&lt;/b&gt;'))
    for (const text of [approved.subject, approved.html, returned.subject, returned.html]) {
        assert.doesNotMatch(text, /prazo|\bdias?\b|\bhoras?\b|úte(is|l)|até \d/i)
    }
})
