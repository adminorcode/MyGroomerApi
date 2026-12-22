// Ticket 076: profissional sem aprovação da equipe (`providers.is_verified` falso) não aparece para
// tutores (busca por área, lista por serviço, perfil público, oferta e fotos) e não recebe pedidos.
// Ele continua vendo a própria prévia. Aprovar pela fila do admin o faz aparecer na hora.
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
const scratchName = `mygroomer_t076_${randomBytes(4).toString('hex')}`
const NOT_VERIFIED = 'Este profissional ainda não foi aprovado pela equipe.'
const PROFILE_NOT_FOUND = 'Perfil do profissional não encontrado'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lK0AAAAASUVORK5CYII=', 'base64')
const petPhoto = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

const ids = {
    tutor: randomUUID(), admin: randomUUID(), pet: randomUUID(), service: randomUUID(), type: randomUUID(),
    verifiedUser: randomUUID(), verifiedProvider: randomUUID(), verifiedOffer: randomUUID(),
    pendingUser: randomUUID(), pendingProvider: randomUUID(), pendingOffer: randomUUID(), pendingPhoto: randomUUID(),
    pendingRequest: randomUUID(),
}
const tag = ids.tutor.slice(0, 8)
// Base dos profissionais e endereço do tutor: ~1 km de distância, raio de 5 km.
const BASE = { latitude: -30.0346, longitude: -51.2177 }
const TUTOR = { latitude: -30.0277, longitude: -51.2287 }
const future = new Date(Date.now() + 10 * 86400000)
const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(future).map(item => [item.type, item.value]))
const date = `${parts.year}-${parts.month}-${parts.day}`
const scheduledAt = new Date(`${date}T10:00:00-03:00`).toISOString()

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

const coverage = () => request(
    `/providers/coverage?address=${encodeURIComponent('Rua do Tutor, 10')}&latitude=${TUTOR.latitude}&longitude=${TUTOR.longitude}`,
    'GET', undefined, tokens.tutor,
)
const coverageIds = response => response.body.data.providers.map(provider => provider.provider_id)
const serviceListIds = response => response.body.data.map(row => row.provider_id)
const slots = offer => request(
    `/bookings/slots?provider_service_id=${offer}&pet_id=${ids.pet}&date=${date}`, 'GET', undefined, tokens.tutor,
)
const book = (offer, at = scheduledAt) => request('/bookings', 'POST', {
    pet_id: ids.pet, provider_service_id: offer, scheduled_at: at, customer_location: 'Endereço fictício — teste 076',
}, tokens.tutor)
const bookingCount = async offer => (await pool.query('SELECT count(*)::int AS total FROM bookings WHERE provider_service_id = $1', [offer])).rows[0].total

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
    for (const name of files) await applyMigration(name)

    await pool.query(
        `INSERT INTO users(id, name, email, password, role, email_verified_at) VALUES
         ($1,'Tutora 076','tutora-${tag}@mygroomer.test','x','customer',NOW()),
         ($2,'Equipe 076','equipe-${tag}@mygroomer.test','x','admin',NOW()),
         ($3,'Groomer Aprovado ${tag}','aprovado-${tag}@mygroomer.test','x','provider',NOW()),
         ($4,'Groomer Em Analise ${tag}','analise-${tag}@mygroomer.test','x','provider',NOW())`,
        [ids.tutor, ids.admin, ids.verifiedUser, ids.pendingUser],
    )
    // Os dois atendem a mesma área, com a mesma oferta e a mesma rotina; só `is_verified` muda.
    await pool.query(
        `INSERT INTO providers(id, user_id, is_verified, travel_gap_minutes, manual_fit, base_address, base_latitude, base_longitude, radius_km, public_photo, public_photo_mime, public_photo_id)
         VALUES ($1,$2,true,30,false,'Rua da Base, 100 - Porto Alegre',$5,$6,5,NULL,NULL,NULL),
                ($3,$4,false,30,false,'Rua da Base, 100 - Porto Alegre',$5,$6,5,$7,'image/png',$8)`,
        [ids.verifiedProvider, ids.verifiedUser, ids.pendingProvider, ids.pendingUser, BASE.latitude, BASE.longitude, png, randomUUID()],
    )
    await pool.query("INSERT INTO professional_types(id, name, is_active) VALUES ($1, 'Groomer', true)", [ids.type])
    await pool.query(
        'INSERT INTO provider_professional_types(provider_id, professional_type_id) VALUES ($1, $3), ($2, $3)',
        [ids.verifiedProvider, ids.pendingProvider, ids.type],
    )
    await pool.query(`INSERT INTO services(id, name, is_active) VALUES ($1, 'Banho ${tag}', true)`, [ids.service])
    await pool.query(
        `INSERT INTO provider_services(id, provider_id, service_id, price, is_active,
            price_small, price_medium, price_large, duration_small_minutes, duration_medium_minutes, duration_large_minutes)
         VALUES ($1,$2,$5,80,true,80,90,100,60,60,60), ($3,$4,$5,80,true,80,90,100,60,60,60)`,
        [ids.verifiedOffer, ids.verifiedProvider, ids.pendingOffer, ids.pendingProvider, ids.service],
    )
    await pool.query(
        `INSERT INTO provider_weekdays(provider_id, weekday, start_minute, end_minute)
         SELECT p.id, d.weekday, 540, 1080 FROM unnest($1::uuid[]) AS p(id) CROSS JOIN generate_series(0, 6) AS d(weekday)`,
        [[ids.verifiedProvider, ids.pendingProvider]],
    )
    await pool.query(
        'INSERT INTO provider_gallery_photos(id, provider_id, mime_type, size, content) VALUES ($1,$2,\'image/png\',$3,$4)',
        [ids.pendingPhoto, ids.pendingProvider, png.length, png],
    )
    await pool.query(
        `INSERT INTO pets(id, owner_id, name, species, breed, size, age_years, weight_kg, photo_url)
         VALUES ($1,$2,'Thor','dog','SRD','small',4,8,$3)`,
        [ids.pet, ids.tutor, petPhoto],
    )
    await pool.query(
        "INSERT INTO provider_verification_requests(id, provider_id, status, submitted_by) VALUES ($1,$2,'pending',$3)",
        [ids.pendingRequest, ids.pendingProvider, ids.pendingUser],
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

test('unverified provider stays out of tutor views and requests until the team approves', async () => {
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
    tokens.admin = generateJwtToken({ id: ids.admin, role: 'admin' })
    tokens.verified = generateJwtToken({ id: ids.verifiedUser, role: 'provider' })
    tokens.pending = generateJwtToken({ id: ids.pendingUser, role: 'provider' })

    // Busca por área: só o aprovado.
    const search = await coverage()
    assert.equal(search.status, 200, JSON.stringify(search.body))
    assert.deepEqual(coverageIds(search), [ids.verifiedProvider])
    assert.equal(search.body.data.providers[0].is_verified, true)

    // Lista por serviço: só o aprovado (esta leitura também popula o cache da lista).
    const byService = await request(`/providers/service/${ids.service}/providers`, 'GET', undefined, tokens.tutor)
    assert.equal(byService.status, 200)
    assert.deepEqual(serviceListIds(byService), [ids.verifiedProvider])

    // Perfil público: o aprovado abre; o não aprovado é 404 com a mesma mensagem de inexistente.
    const verifiedProfile = await request(`/providers/${ids.verifiedOffer}/profile`, 'GET', undefined, tokens.tutor)
    assert.equal(verifiedProfile.status, 200)
    assert.equal(verifiedProfile.body.data.provider_id, ids.verifiedProvider)
    const hiddenProfile = await request(`/providers/${ids.pendingOffer}/profile`, 'GET', undefined, tokens.tutor)
    assert.equal(hiddenProfile.status, 404)
    assert.equal(hiddenProfile.body.message, PROFILE_NOT_FOUND)
    const missingProfile = await request(`/providers/${randomUUID()}/profile`, 'GET', undefined, tokens.tutor)
    assert.equal(missingProfile.body.message, hiddenProfile.body.message)
    // Outro profissional também não vê o perfil de quem está em análise.
    assert.equal((await request(`/providers/${ids.pendingOffer}/profile`, 'GET', undefined, tokens.verified)).status, 404)

    // Oferta, cardápio público e fotos seguem o perfil.
    assert.equal((await request(`/providers/${ids.verifiedOffer}`, 'GET', undefined, tokens.tutor)).status, 200)
    assert.equal((await request(`/providers/${ids.pendingOffer}`, 'GET', undefined, tokens.tutor)).status, 404)
    const verifiedMenu = await request(`/providers?providerId=${ids.verifiedProvider}`, 'GET', undefined, tokens.tutor)
    assert.equal(verifiedMenu.status, 200)
    assert.deepEqual(verifiedMenu.body.data.map(offer => offer.id), [ids.verifiedOffer])
    const hiddenMenu = await request(`/providers?providerId=${ids.pendingProvider}`, 'GET', undefined, tokens.tutor)
    assert.equal(hiddenMenu.status, 200)
    assert.deepEqual(hiddenMenu.body.data, [])
    assert.equal((await request(`/providers/public-photo/${ids.pendingProvider}`, 'GET', undefined, tokens.tutor)).status, 404)
    assert.equal((await request(`/providers/gallery/${ids.pendingPhoto}`, 'GET', undefined, tokens.tutor)).status, 404)

    // O próprio profissional em análise continua vendo a prévia, a oferta, o cardápio e as fotos.
    const ownPreview = await request('/providers/me/public-profile', 'GET', undefined, tokens.pending)
    assert.equal(ownPreview.status, 200)
    assert.equal(ownPreview.body.data.is_verified, false)
    const ownProfile = await request(`/providers/${ids.pendingOffer}/profile`, 'GET', undefined, tokens.pending)
    assert.equal(ownProfile.status, 200)
    assert.equal(ownProfile.body.data.provider_id, ids.pendingProvider)
    assert.equal((await request(`/providers/${ids.pendingOffer}`, 'GET', undefined, tokens.pending)).status, 200)
    const ownMenu = await request('/providers', 'GET', undefined, tokens.pending)
    assert.equal(ownMenu.status, 200)
    assert.deepEqual(ownMenu.body.data.map(offer => offer.id), [ids.pendingOffer])
    assert.equal((await request(`/providers/public-photo/${ids.pendingProvider}`, 'GET', undefined, tokens.pending)).status, 200)
    assert.equal((await request(`/providers/gallery/${ids.pendingPhoto}`, 'GET', undefined, tokens.pending)).status, 200)

    // Pedido: horários e criação são recusados com 422 e mensagem clara; nada é gravado.
    const hiddenSlots = await slots(ids.pendingOffer)
    assert.equal(hiddenSlots.status, 422)
    assert.equal(hiddenSlots.body.message, NOT_VERIFIED)
    const refused = await book(ids.pendingOffer)
    assert.equal(refused.status, 422, JSON.stringify(refused.body))
    assert.equal(refused.body.message, NOT_VERIFIED)
    assert.equal(await bookingCount(ids.pendingOffer), 0)

    // O aprovado recebe o pedido normalmente.
    const openSlots = await slots(ids.verifiedOffer)
    assert.equal(openSlots.status, 200, JSON.stringify(openSlots.body))
    const firstSlot = openSlots.body.data.slots[0]
    assert.ok(firstSlot, 'o profissional aprovado tem horário livre')
    const created = await book(ids.verifiedOffer, firstSlot)
    assert.equal(created.status, 201, JSON.stringify(created.body))
    assert.equal(created.body.data.booking.booking_status, 'pending_confirmation')
    assert.equal(await bookingCount(ids.verifiedOffer), 1)

    // A equipe aprova: o profissional aparece na hora, inclusive na lista por serviço (cache limpo).
    const approved = await request(`/admin/provider-verifications/${ids.pendingRequest}/approve`, 'POST', undefined, tokens.admin)
    assert.equal(approved.status, 200, JSON.stringify(approved.body))
    assert.deepEqual(coverageIds(await coverage()).sort(), [ids.verifiedProvider, ids.pendingProvider].sort())
    const byServiceAfter = await request(`/providers/service/${ids.service}/providers`, 'GET', undefined, tokens.tutor)
    assert.deepEqual(serviceListIds(byServiceAfter).sort(), [ids.verifiedProvider, ids.pendingProvider].sort())
    assert.equal((await request(`/providers/${ids.pendingOffer}/profile`, 'GET', undefined, tokens.tutor)).status, 200)
    assert.equal((await request(`/providers/gallery/${ids.pendingPhoto}`, 'GET', undefined, tokens.tutor)).status, 200)
    const approvedSlots = await slots(ids.pendingOffer)
    assert.equal(approvedSlots.status, 200)
    const laterSlot = approvedSlots.body.data.slots.find(slot => new Date(slot).getTime() >= new Date(firstSlot).getTime() + 3 * 3600000)
    assert.ok(laterSlot, 'há horário livre depois do primeiro pedido')
    const accepted = await book(ids.pendingOffer, laterSlot)
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body))
})
