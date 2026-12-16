// Plano 040: produtos do tutor na solicitação. Usa a API em :3000 com o banco mygroomer_dev,
// como o teste do plano 009; os dados criados aqui são removidos no after().
require('dotenv').config({ quiet: true })
const { test, before, beforeEach, after } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { Pool } = require('pg')
const { hash } = require('bcrypt')

const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const base = 'http://127.0.0.1:3000/api/v1'
const ids = Object.fromEntries(['tutor', 'professional', 'outsider', 'provider', 'otherProvider', 'offer', 'secondOffer', 'small', 'medium', 'foreignPet'].map(key => [key, randomUUID()]))
const emails = {
    tutor: `req-tutor-${ids.tutor}@mygroomer.test`,
    professional: `req-pro-${ids.professional}@mygroomer.test`,
    outsider: `req-out-${ids.outsider}@mygroomer.test`,
}
const seedId = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const timezone = 'America/Sao_Paulo'
const future = new Date(Date.now() + 10 * 86400000)
const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(future).map(item => [item.type, item.value]))
const date = `${parts.year}-${parts.month}-${parts.day}`
const iso = clock => new Date(`${date}T${clock}:00-03:00`).toISOString()
const dayKeys = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const openDay = { enabled: true, start: '09:00', end: '18:00', break_start: '12:00', break_end: '13:00' }
const routine = () => ({ days: Object.fromEntries(dayKeys.map(day => [day, { ...openDay }])), travel_gap_minutes: 30, manual_fit: false })
let tutorToken, professionalToken, outsiderToken
let ready = false

const request = async (route, method = 'GET', body, token = tutorToken) => {
    const response = await fetch(base + route, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
    })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : {} }
}

const querySlots = (pet = ids.small, offer = ids.offer) => request(
    `/bookings/slots?provider_service_id=${offer}&pet_id=${pet}&date=${date}`, 'GET', undefined, tutorToken,
)

const book = (at, pet = ids.small, offer = ids.offer, extra = {}, token = tutorToken) => request('/bookings', 'POST', {
    pet_id: pet,
    provider_service_id: offer,
    scheduled_at: at,
    customer_location: 'Endereço fictício — teste 040',
    ...extra,
}, token)

const saveRoutine = async value => {
    const response = await request('/providers/weekly-availability', 'PUT', value, professionalToken)
    assert.equal(response.status, 200, JSON.stringify(response.body))
}

const clearBookings = async () => {
    await pool.query('DELETE FROM payments WHERE booking_id IN (SELECT id FROM bookings WHERE provider_service_id = ANY($1::uuid[]))', [[ids.offer, ids.secondOffer]])
    await pool.query('DELETE FROM bookings WHERE provider_service_id = ANY($1::uuid[])', [[ids.offer, ids.secondOffer]])
}

before(async () => {
    assert.equal(process.env.LOCAL_TEST_MODE, 'true')
    const url = new URL(process.env.DATABASE_URL)
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.pathname === '/mygroomer_dev', 'Refusing nonlocal database')
    const passwordHash = await hash('admin', 10)
    for (const [key, role] of [['tutor', 'customer'], ['professional', 'provider'], ['outsider', 'provider']]) {
    // 076: só profissional aprovado pela equipe recebe pedidos; o fixture representa um aprovado.
        await pool.query(`INSERT INTO users(id, name, email, password, role, email_verified_at)
            VALUES ($1,$2,$3,$4,$5,NOW())`, [ids[key], `Fixture 040 ${key}`, emails[key], passwordHash, role])
    }
    await pool.query(`INSERT INTO providers(id, user_id, is_verified, travel_gap_minutes, manual_fit)
        VALUES ($1,$2,true,30,false)`, [ids.provider, ids.professional])
    await pool.query(`INSERT INTO providers(id, user_id, travel_gap_minutes, manual_fit)
        VALUES ($1,$2,30,false)`, [ids.otherProvider, ids.outsider])
    for (const [offer, service] of [[ids.offer, seedId(5)], [ids.secondOffer, seedId(6)]]) {
        await pool.query(`INSERT INTO provider_services(id, provider_id, service_id, price, is_active, custom_name,
            price_small, price_medium, price_large, duration_small_minutes, duration_medium_minutes, duration_large_minutes)
            VALUES ($1,$2,$3,50,true,$4,50,80,100,30,60,90)`, [offer, ids.provider, service, offer === ids.offer ? 'Banho customizado' : null])
    }
    const petPhoto = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
    await pool.query(`INSERT INTO pets(id, owner_id, name, species, breed, size, age_years, weight_kg, photo_url)
        VALUES ($1,$2,'Pet small','dog','SRD','small',2,6.5,$3)`, [ids.small, ids.tutor, petPhoto])
    await pool.query(`INSERT INTO pets(id, owner_id, name, species, breed, size, age_years, weight_kg, photo_url)
        VALUES ($1,$2,'Pet medium','dog','SRD','medium',3,12,$3)`, [ids.medium, ids.tutor, petPhoto])
    await pool.query(`INSERT INTO pets(id, owner_id, name, species, breed, size, age_years, weight_kg, photo_url)
        VALUES ($1,$2,'Pet alheio','cat','SRD','small',3,4,$3)`, [ids.foreignPet, ids.professional, petPhoto])
    const tutor = await request('/auth/login', 'POST', { email: emails.tutor, password: 'admin' }, null)
    const professional = await request('/auth/login', 'POST', { email: emails.professional, password: 'admin' }, null)
    assert.equal(tutor.status, 200)
    assert.equal(professional.status, 200)
    const outsider = await request('/auth/login', 'POST', { email: emails.outsider, password: 'admin' }, null)
    assert.equal(outsider.status, 200)
    outsiderToken = outsider.body.token
    tutorToken = tutor.body.token
    professionalToken = professional.body.token
    ready = true
})

beforeEach(async () => {
    if (!ready) return
    await clearBookings()
    await pool.query('UPDATE provider_services SET is_active = true WHERE id = ANY($1::uuid[])', [[ids.offer, ids.secondOffer]])
    await saveRoutine(routine())
})

after(async () => {
    await clearBookings()
    await pool.query('DELETE FROM pets WHERE owner_id = ANY($1::uuid[])', [[ids.tutor, ids.professional]])
    await pool.query('DELETE FROM provider_services WHERE provider_id = $1', [ids.provider])
    await pool.query('DELETE FROM providers WHERE id = ANY($1::uuid[])', [[ids.provider, ids.otherProvider]])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ids.tutor, ids.professional, ids.outsider]])
    await pool.end()
})


const storedProducts = async id => (await pool.query('SELECT tutor_products FROM bookings WHERE id = $1', [id])).rows[0].tutor_products
const rowCount = async () => (await pool.query('SELECT id FROM bookings WHERE customer_id = $1', [ids.tutor])).rowCount

test('AC-01/AC-04: option absent or off creates the request without the text', async () => {
    const [first, second] = (await querySlots()).body.data.slots
    const absent = await book(first)
    assert.equal(absent.status, 201, JSON.stringify(absent.body))
    assert.equal(absent.body.data.booking.tutor_products, null)
    assert.equal(await storedProducts(absent.body.data.booking.id), null)

    const off = await book(second, ids.medium, ids.offer, { brings_own_products: false, tutor_products: null })
    assert.equal(off.status, 201, JSON.stringify(off.body))
    assert.equal(off.body.data.booking.tutor_products, null)
    assert.equal(await storedProducts(off.body.data.booking.id), null)
})

test('AC-02: option on with empty, blank or missing text answers 400 and saves nothing', async () => {
    const at = (await querySlots()).body.data.slots[0]
    for (const extra of [
        { brings_own_products: true },
        { brings_own_products: true, tutor_products: '' },
        { brings_own_products: true, tutor_products: '   \n ' },
        { brings_own_products: true, tutor_products: 'x'.repeat(501) },
    ]) {
        const response = await book(at, ids.small, ids.offer, extra)
        assert.equal(response.status, 400, JSON.stringify(extra))
        assert.equal(response.body.errors[0].field, 'tutor_products')
    }
    assert.equal((await book(at, ids.small, ids.offer, { brings_own_products: 'sim', tutor_products: 'Shampoo' })).status, 400)
    assert.equal(await rowCount(), 0)
})

test('AC-02/AC-03: option on stores trimmed text, groomer reads it and can refuse', async () => {
    const at = (await querySlots()).body.data.slots[0]
    const created = await book(at, ids.small, ids.offer, { brings_own_products: true, tutor_products: '  Shampoo hipoalergênico e toalha  ' })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const id = created.body.data.booking.id
    assert.equal(created.body.data.booking.tutor_products, 'Shampoo hipoalergênico e toalha')
    assert.equal(await storedProducts(id), 'Shampoo hipoalergênico e toalha')

    const detail = await request(`/bookings/${id}`, 'GET', undefined, professionalToken)
    assert.equal(detail.status, 200, JSON.stringify(detail.body))
    assert.equal(detail.body.data.tutor_products, 'Shampoo hipoalergênico e toalha')

    const list = await request('/bookings?as=provider&status=pending_confirmation', 'GET', undefined, professionalToken)
    assert.equal(list.status, 200, JSON.stringify(list.body))
    const listed = list.body.data.find(item => item.id === id)
    assert.ok(listed, 'request missing from provider list')
    assert.equal(listed.tutor_products, 'Shampoo hipoalergênico e toalha')

    const incoming = await request('/providers/requests?group=pending', 'GET', undefined, professionalToken)
    assert.equal(incoming.status, 200, JSON.stringify(incoming.body))
    const card = incoming.body.data.requests.find(item => item.id === id)
    assert.ok(card, 'request missing from incoming requests')
    assert.equal(card.tutor_products, 'Shampoo hipoalergênico e toalha')

    assert.equal((await request(`/bookings/${id}`, 'GET', undefined, outsiderToken)).status, 403)

    const refused = await request(`/bookings/${id}/status`, 'PATCH', { booking_status: 'cancelled' }, professionalToken)
    assert.equal(refused.status, 200, JSON.stringify(refused.body))
    const row = (await pool.query('SELECT booking_status, provider_rejected_at FROM bookings WHERE id = $1', [id])).rows[0]
    assert.equal(row.booking_status, 'cancelled')
    assert.ok(row.provider_rejected_at)
})

test('database rejects blank text written outside the API', async () => {
    const at = (await querySlots()).body.data.slots[0]
    const created = await book(at)
    await assert.rejects(pool.query("UPDATE bookings SET tutor_products = '  ' WHERE id = $1", [created.body.data.booking.id]), /bookings_tutor_products_check/)
})

test('AC-02: exactly 500 characters are accepted', async () => {
    const at = (await querySlots()).body.data.slots[0]
    const text = 'p'.repeat(500)
    const created = await book(at, ids.small, ids.offer, { brings_own_products: true, tutor_products: text })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    assert.equal(await storedProducts(created.body.data.booking.id), text)
})

test('repeated request keeps the original booking and its products (idempotent)', async () => {
    const at = (await querySlots()).body.data.slots[0]
    const first = await book(at)
    assert.equal(first.status, 201)
    const again = await book(at, ids.small, ids.offer, { brings_own_products: true, tutor_products: 'Shampoo' })
    assert.equal(again.status, 200)
    assert.equal(again.body.data.created, false)
    assert.equal(again.body.data.booking.id, first.body.data.booking.id)
    assert.equal(again.body.data.booking.tutor_products, null)
    assert.equal(await rowCount(), 1)
})
