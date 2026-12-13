// Ticket 066 (épico 060): moderação de avaliações (D06).
// Roda num banco descartável criado no PostgreSQL local, com todas as migrations e a API montada
// em processo numa porta efêmera. Não toca em mygroomer_dev nem na API do usuário em :3000.
require('dotenv').config({ quiet: true })
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID, randomBytes } = require('node:crypto')
const { readdirSync, readFileSync } = require('node:fs')
const path = require('node:path')
const bcrypt = require('bcrypt')
const { Pool } = require('pg')

const migrationsDir = path.resolve(__dirname, '../migrations')
const target = '033_review_moderation.sql'
const scratchName = `mygroomer_m066_${randomBytes(4).toString('hex')}`
const PASSWORD = 'senha-de-teste'

const ids = {
    author: randomUUID(), other: randomUUID(), professional: randomUUID(), admin: randomUUID(),
    provider: randomUUID(), service: randomUUID(), offer: randomUUID(), pet: randomUUID(), otherPet: randomUUID(),
    b1: randomUUID(), b2: randomUUID(), b3: randomUUID(),
    good: randomUUID(), offensive: randomUUID(), fair: randomUUID(),
}
const tag = ids.author.slice(0, 8)
const emails = {
    author: `autora-${tag}@mygroomer.test`,
    other: `tutor-${tag}@mygroomer.test`,
    professional: `groomer-${tag}@mygroomer.test`,
}
const BASE = { latitude: -30.0346, longitude: -51.2177 }
const TUTOR = { latitude: -30.0277, longitude: -51.2287 }
const OFFENSIVE_TEXT = 'Texto ofensivo de teste com telefone 51 99999-0000.'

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

const reviewRow = async id => (await pool.query(
    'SELECT rating, comment, hidden_at, hidden_reason, hidden_note, hidden_by, restored_at, restore_reason, moderation_notice_status FROM reviews WHERE id = $1',
    [id],
)).rows[0]
const auditRows = async id => (await pool.query(
    "SELECT action, reason, actor_id, changes FROM admin_audit_log WHERE target_type = 'review' AND target_id = $1 ORDER BY created_at, id",
    [id],
)).rows

/** Média e contagem nas três consultas públicas: perfil, detalhe da oferta e busca por cobertura. */
const publicStats = async () => {
    const profile = await request(`/providers/${ids.offer}/profile`, 'GET', undefined, tokens.other)
    assert.equal(profile.status, 200, JSON.stringify(profile.body))
    const offer = await request(`/providers/${ids.offer}`, 'GET', undefined, tokens.other)
    assert.equal(offer.status, 200, JSON.stringify(offer.body))
    const coverage = await request(
        `/providers/coverage?address=${encodeURIComponent('Rua do Tutor, 10')}&latitude=${TUTOR.latitude}&longitude=${TUTOR.longitude}`,
        'GET', undefined, tokens.other,
    )
    assert.equal(coverage.status, 200, JSON.stringify(coverage.body))
    const card = coverage.body.data.providers.find(provider => provider.provider_id === ids.provider)
    assert.ok(card, 'profissional aparece na busca')
    const list = await request(`/reviews?providerId=${ids.professional}&limit=20`, 'GET', undefined, tokens.other)
    assert.equal(list.status, 200)
    return {
        profile: [profile.body.data.average_rating, profile.body.data.review_count],
        offer: [Number(offer.body.data.average_rating), Number(offer.body.data.review_count)],
        coverage: [card.average_rating, card.review_count],
        publicIds: list.body.data.map(review => review.id).sort(),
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

    // Todas as migrations, até a mais recente (o `authenticate` lê colunas do 065).
    const files = readdirSync(migrationsDir).filter(name => /^\d+.*\.sql$/.test(name)).sort()
    assert.ok(files.includes(target))
    for (const name of files) await applyMigration(name)

    const hash = await bcrypt.hash(PASSWORD, 4)
    await pool.query(
        `INSERT INTO users(id, name, email, password, role, email_verified_at) VALUES
         ($1,'Autora Bia',$2,$7,'customer',NOW()),
         ($3,'Tutor Davi',$4,$7,'customer',NOW()),
         ($5,'Groomer Caio',$6,$7,'provider',NOW()),
         ($8,'Equipe Ana','equipe-${tag}@mygroomer.test',$7,'admin',NOW())`,
        [ids.author, emails.author, ids.other, emails.other, ids.professional, emails.professional, hash, ids.admin],
    )
    await pool.query(
        `INSERT INTO providers(id, user_id, is_verified, travel_gap_minutes, manual_fit, base_address, base_latitude, base_longitude, radius_km)
         VALUES ($1,$2,true,30,false,'Rua da Base, 100 - Porto Alegre',$3,$4,5)`,
        [ids.provider, ids.professional, BASE.latitude, BASE.longitude],
    )
    await pool.query(`INSERT INTO services(id, name, is_active) VALUES ($1, 'Banho ${tag}', true)`, [ids.service])
    await pool.query(
        'INSERT INTO provider_services(id, provider_id, service_id, price, is_active) VALUES ($1,$2,$3,80,true)',
        [ids.offer, ids.provider, ids.service],
    )
    await pool.query(
        `INSERT INTO pets(id, owner_id, name, species, breed, size, age_years) VALUES
         ($1,$2,'Thor','dog','Vira-lata','medium',4), ($3,$4,'Mia','cat','SRD','small',2)`,
        [ids.pet, ids.author, ids.otherPet, ids.other],
    )
    await pool.query(
        `INSERT INTO bookings(id, customer_id, provider_service_id, pet_id, scheduled_at, booking_status, duration_minutes, service_price) VALUES
         ($1,$4,$5,$6,NOW() - interval '9 days','completed',60,80),
         ($2,$4,$5,$6,NOW() - interval '6 days','completed',60,80),
         ($3,$7,$5,$8,NOW() - interval '3 days','completed',60,80)`,
        [ids.b1, ids.b2, ids.b3, ids.author, ids.offer, ids.pet, ids.other, ids.otherPet],
    )
    // Média visível inicial: (5 + 1 + 3) / 3 = 3.0, três avaliações.
    await pool.query(
        `INSERT INTO reviews(id, customer_id, provider_user_id, booking_id, rating, comment, created_at) VALUES
         ($1,$4,$6,$7,5,'Ótimo atendimento.',NOW() - interval '8 days'),
         ($2,$4,$6,$8,1,$10,NOW() - interval '5 days'),
         ($3,$5,$6,$9,3,'Razoável.',NOW() - interval '2 days')`,
        [ids.good, ids.offensive, ids.fair, ids.author, ids.other, ids.professional, ids.b1, ids.b2, ids.b3, OFFENSIVE_TEXT],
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

test('migration 033 keeps the moderation state consistent', async () => {
    await assert.rejects(pool.query('UPDATE reviews SET hidden_at = now() WHERE id = $1', [ids.good]))
    await assert.rejects(pool.query("UPDATE reviews SET hidden_at = now(), hidden_reason = 'spam' WHERE id = $1", [ids.good]))
    await assert.rejects(pool.query("UPDATE reviews SET hidden_reason = 'offensive' WHERE id = $1", [ids.good]))
    await assert.rejects(pool.query("UPDATE reviews SET restored_at = now(), restore_reason = '  ' WHERE id = $1", [ids.good]))
    await assert.rejects(pool.query("UPDATE reviews SET moderation_notice_status = 'queued', moderation_notice_recorded_at = now() WHERE id = $1", [ids.good]))
    assert.equal((await reviewRow(ids.good)).hidden_at, null)
})

test('admin lists, hides and restores reviews; public profile, average and count follow', async () => {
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
    for (const [key, email] of [['author', emails.author], ['other', emails.other], ['professional', emails.professional]]) {
        const login = await request('/auth/login', 'POST', { email, password: PASSWORD })
        assert.equal(login.status, 200, JSON.stringify(login.body))
        tokens[key] = login.body.token
    }

    // Recusa a quem não é admin: 401 sem token, 403 para tutor e profissional.
    const routes = [
        ['/admin/reviews', 'GET', undefined],
        [`/admin/reviews/${ids.offensive}/hide`, 'POST', { reason: 'offensive' }],
        [`/admin/reviews/${ids.offensive}/restore`, 'POST', { reason: 'Revisão da equipe.' }],
    ]
    for (const [route, method, body] of routes) {
        assert.equal((await request(route, method, body)).status, 401, route)
        assert.equal((await request(route, method, body, tokens.author)).status, 403, route)
        assert.equal((await request(route, method, body, tokens.professional)).status, 403, route)
    }
    assert.equal((await reviewRow(ids.offensive)).hidden_at, null, 'recusas não mudam nada')

    // AC-01: lista recente com nota, texto, autor, profissional, data e situação; filtros.
    const all = await request('/admin/reviews', 'GET', undefined, tokens.admin)
    assert.equal(all.status, 200, JSON.stringify(all.body))
    assert.deepEqual(all.body.data.items.map(item => item.id), [ids.fair, ids.offensive, ids.good])
    assert.equal(all.body.data.total, 3)
    const listed = all.body.data.items[1]
    assert.equal(listed.rating, 1)
    assert.equal(listed.comment, OFFENSIVE_TEXT)
    assert.deepEqual(listed.author, { id: ids.author, name: 'Autora Bia', email: emails.author })
    assert.deepEqual(listed.provider, { user_id: ids.professional, provider_id: ids.provider, name: 'Groomer Caio' })
    assert.ok(listed.created_at)
    assert.equal(listed.status, 'visible')
    assert.equal(listed.hidden, null)
    const byRating = await request('/admin/reviews?rating=1', 'GET', undefined, tokens.admin)
    assert.deepEqual(byRating.body.data.items.map(item => item.id), [ids.offensive])
    const byProviderName = await request('/admin/reviews?provider=caio', 'GET', undefined, tokens.admin)
    assert.equal(byProviderName.body.data.total, 3)
    const byProviderMiss = await request('/admin/reviews?provider=ninguem', 'GET', undefined, tokens.admin)
    assert.equal(byProviderMiss.body.data.total, 0)
    const byProviderId = await request(`/admin/reviews?provider_user_id=${ids.professional}&rating=5`, 'GET', undefined, tokens.admin)
    assert.deepEqual(byProviderId.body.data.items.map(item => item.id), [ids.good])
    const paged = await request('/admin/reviews?page=2&page_size=2', 'GET', undefined, tokens.admin)
    assert.deepEqual(paged.body.data.items.map(item => item.id), [ids.good])
    assert.equal(paged.body.data.total, 3)
    assert.equal((await request('/admin/reviews?rating=6', 'GET', undefined, tokens.admin)).status, 400)
    assert.equal((await request('/admin/reviews?status=gone', 'GET', undefined, tokens.admin)).status, 400)

    // Antes: média 3.0 e três avaliações em todas as consultas públicas.
    const beforeStats = await publicStats()
    assert.deepEqual(beforeStats.profile, [3, 3])
    assert.deepEqual(beforeStats.offer, [3, 3])
    assert.deepEqual(beforeStats.coverage, [3, 3])
    assert.deepEqual(beforeStats.publicIds, [ids.good, ids.offensive, ids.fair].sort())

    // AC-02: nada edita nota ou texto. Campos extras recusados; não há rota de edição.
    const editAttempt = await request(`/admin/reviews/${ids.offensive}/hide`, 'POST', { reason: 'offensive', rating: 5, comment: 'x' }, tokens.admin)
    assert.equal(editAttempt.status, 400)
    for (const method of ['PUT', 'PATCH']) {
        assert.equal((await request(`/admin/reviews/${ids.offensive}`, method, { rating: 5 }, tokens.admin)).status, 404, method)
        assert.equal((await request(`/reviews/${ids.offensive}`, method, { rating: 5 }, tokens.author)).status, 404, method)
    }
    assert.equal((await request(`/admin/reviews/${ids.offensive}`, 'DELETE', undefined, tokens.admin)).status, 404)

    // AC-03: motivo obrigatório, entre os três de D06.
    assert.equal((await request(`/admin/reviews/${ids.offensive}/hide`, 'POST', {}, tokens.admin)).status, 400)
    assert.equal((await request(`/admin/reviews/${ids.offensive}/hide`, 'POST', { reason: 'spam' }, tokens.admin)).status, 400)
    assert.equal((await request(`/admin/reviews/${ids.offensive}/hide`, 'POST', { reason: 'offensive', note: 'x'.repeat(501) }, tokens.admin)).status, 400)
    assert.equal((await request(`/admin/reviews/${randomUUID()}/hide`, 'POST', { reason: 'offensive' }, tokens.admin)).status, 404)
    assert.equal((await request('/admin/reviews/nao-e-uuid/hide', 'POST', { reason: 'offensive' }, tokens.admin)).status, 400)
    assert.equal((await reviewRow(ids.offensive)).hidden_at, null)

    const hidden = await request(`/admin/reviews/${ids.offensive}/hide`, 'POST', { reason: 'personal_data', note: '  Telefone no texto.  ' }, tokens.admin)
    assert.equal(hidden.status, 200, JSON.stringify(hidden.body))
    // AC-05: aviso ao autor registrado sem envio no modo local.
    assert.equal(hidden.body.notice_status, 'logged')
    assert.equal(hidden.body.data.status, 'hidden')
    assert.equal(hidden.body.data.hidden.reason, 'personal_data')
    assert.equal(hidden.body.data.hidden.reason_label, 'Dado pessoal')
    assert.equal(hidden.body.data.hidden.note, 'Telefone no texto.')
    assert.equal(hidden.body.data.hidden.by_name, 'Equipe Ana')
    assert.equal(hidden.body.data.notice.status, 'logged')
    const stored = await reviewRow(ids.offensive)
    assert.equal(stored.rating, 1, 'nota intacta')
    assert.equal(stored.comment, OFFENSIVE_TEXT, 'texto intacto')
    assert.equal(stored.hidden_by, ids.admin)
    assert.equal(stored.moderation_notice_status, 'logged')
    assert.equal((await request(`/admin/reviews/${ids.offensive}/hide`, 'POST', { reason: 'offensive' }, tokens.admin)).status, 409)

    // AC-04: some do perfil, da lista pública, da média e da contagem: (5 + 3) / 2 = 4.0, duas.
    const hiddenStats = await publicStats()
    assert.deepEqual(hiddenStats.profile, [4, 2])
    assert.deepEqual(hiddenStats.offer, [4, 2])
    assert.deepEqual(hiddenStats.coverage, [4, 2])
    assert.deepEqual(hiddenStats.publicIds, [ids.good, ids.fair].sort())
    const proOwn = await request('/reviews', 'GET', undefined, tokens.professional)
    assert.deepEqual(proOwn.body.data.map(review => review.id).sort(), [ids.good, ids.fair].sort(), 'profissional vê como no perfil')
    assert.equal((await request(`/reviews/${ids.offensive}`, 'GET', undefined, tokens.other)).status, 404, 'oculta não aparece a terceiros')
    assert.equal((await request(`/reviews/${ids.offensive}`, 'GET', undefined, tokens.professional)).status, 404)
    assert.equal((await request(`/reviews/${ids.offensive}`, 'GET', undefined, tokens.author)).status, 200, 'o autor ainda vê a própria avaliação')

    // AC-07: situação e motivo na lista do admin; filtro por situação; rastro.
    const hiddenList = await request('/admin/reviews?status=hidden', 'GET', undefined, tokens.admin)
    assert.deepEqual(hiddenList.body.data.items.map(item => item.id), [ids.offensive])
    assert.equal(hiddenList.body.data.items[0].hidden.reason_label, 'Dado pessoal')
    assert.equal((await request('/admin/reviews?status=visible', 'GET', undefined, tokens.admin)).body.data.total, 2)
    let audit = await auditRows(ids.offensive)
    assert.equal(audit.length, 1)
    assert.equal(audit[0].action, 'review.hide')
    assert.equal(audit[0].actor_id, ids.admin)
    assert.equal(audit[0].reason, 'Dado pessoal')
    assert.equal(audit[0].changes.reason_code, 'personal_data')
    assert.equal(audit[0].changes.note, 'Telefone no texto.')
    assert.deepEqual(audit[0].changes.hidden, { from: false, to: true })
    const trail = await request(`/admin/audit-log?target_type=review&target_id=${ids.offensive}`, 'GET', undefined, tokens.admin)
    assert.equal(trail.status, 200)
    assert.equal(trail.body.data.items[0].action, 'review.hide')

    // AC-06: restaurar exige motivo e devolve ao perfil e à média.
    assert.equal((await request(`/admin/reviews/${ids.offensive}/restore`, 'POST', {}, tokens.admin)).status, 400)
    assert.equal((await request(`/admin/reviews/${ids.offensive}/restore`, 'POST', { reason: '   ' }, tokens.admin)).status, 400)
    assert.equal((await request(`/admin/reviews/${ids.offensive}/restore`, 'POST', { reason: 'abc' }, tokens.admin)).status, 400)
    assert.equal((await request(`/admin/reviews/${ids.good}/restore`, 'POST', { reason: 'Nada a restaurar.' }, tokens.admin)).status, 409)
    const restored = await request(`/admin/reviews/${ids.offensive}/restore`, 'POST', { reason: 'Autora removeu o telefone por e-mail.' }, tokens.admin)
    assert.equal(restored.status, 200, JSON.stringify(restored.body))
    assert.equal(restored.body.data.status, 'visible')
    assert.equal(restored.body.data.hidden, null)
    assert.equal(restored.body.data.restored.reason, 'Autora removeu o telefone por e-mail.')
    assert.equal(restored.body.data.restored.by_name, 'Equipe Ana')
    const back = await reviewRow(ids.offensive)
    assert.equal(back.rating, 1)
    assert.equal(back.comment, OFFENSIVE_TEXT)
    const restoredStats = await publicStats()
    assert.deepEqual(restoredStats.profile, [3, 3])
    assert.deepEqual(restoredStats.offer, [3, 3])
    assert.deepEqual(restoredStats.coverage, [3, 3])
    assert.deepEqual(restoredStats.publicIds, [ids.good, ids.offensive, ids.fair].sort())
    assert.equal((await request(`/reviews/${ids.offensive}`, 'GET', undefined, tokens.other)).status, 200)
    assert.equal((await request(`/admin/reviews/${ids.offensive}/restore`, 'POST', { reason: 'De novo, sem efeito.' }, tokens.admin)).status, 409)

    audit = await auditRows(ids.offensive)
    assert.deepEqual(audit.map(row => row.action), ['review.hide', 'review.restore'])
    assert.equal(audit[1].reason, 'Autora removeu o telefone por e-mail.')
    assert.equal(audit[1].changes.previous_reason_code, 'personal_data')
})

test('a failed audit write rolls the hide back', async () => {
    // Admin inexistente: a escrita ou o rastro falha dentro da transação e nada fica gravado.
    const { applyReviewHide } = require('../dist/modules/admin-reviews/admin-reviews.service')
    const { withTransaction } = require('../dist/shared/db/transaction')
    await assert.rejects(withTransaction(client => applyReviewHide(client, randomUUID(), ids.fair, { reason: 'unrelated' })))
    assert.equal((await reviewRow(ids.fair)).hidden_at, null)
    assert.equal((await auditRows(ids.fair)).length, 0)
})
