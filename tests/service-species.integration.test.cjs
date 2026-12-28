// Plano 074: espécies por serviço, gato sem porte e busca por espécie.
// Banco descartável no PostgreSQL local, parado na 037 com dados antigos e então convertido pela 038,
// com a API em processo numa porta efêmera. Não toca em mygroomer_dev nem na API em :3000.
require('dotenv').config({ quiet: true })
const { test, before, beforeEach, after } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID, randomBytes } = require('node:crypto')
const { readdirSync, readFileSync } = require('node:fs')
const path = require('node:path')
const { Pool } = require('pg')

const migrationsDir = path.resolve(__dirname, '../migrations')
const target = '038_service_species.sql'
const scratchName = `mygroomer_m074_${randomBytes(4).toString('hex')}`
const photo = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
const point = { latitude: -30.0277, longitude: -51.2287 }

const ids = Object.fromEntries([
    'tutor', 'dogPro', 'catPro', 'bothPro', 'dogProvider', 'catProvider', 'bothProvider', 'category', 'type', 'service', 'otherService',
    'dogOffer', 'catOffer', 'bothOffer', 'bothDogOnly', 'dog', 'cat', 'other',
    'oldCatBooking', 'recordedCatBooking', 'doneCatBooking', 'oldDogBooking', 'otherBooking',
].map(key => [key, randomUUID()]))

const future = new Date(Date.now() + 10 * 86400000)
const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(future)
const at = clock => new Date(`${date}T${clock}:00-03:00`).toISOString()

let adminPool
let pool
let server
let base
let originalUrl
const tokens = {}

const request = async (route, method = 'GET', body, token = tokens.tutor) => {
    const response = await fetch(base + route, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
    })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : {} }
}
const ok = response => {
    assert.ok(response.status < 300, `${response.status} ${JSON.stringify(response.body)}`)
    return response.body.data
}
const refused = (response, status, message) => {
    assert.equal(response.status, status, JSON.stringify(response.body))
    const texts = [response.body.message, ...(response.body.errors ?? []).map(error => error.message)]
    assert.ok(texts.some(text => message instanceof RegExp ? message.test(text) : text === message), JSON.stringify(texts))
}
const row = async (table, id) => (await pool.query(`SELECT * FROM ${table} WHERE id = $1`, [id])).rows[0]

const applyMigration = async name => {
    const client = await pool.connect()
    try {
        await client.query('BEGIN')
        await client.query(readFileSync(path.join(migrationsDir, name), 'utf8'))
        await client.query('COMMIT')
    } catch (error) {
        await client.query('ROLLBACK')
        throw error
    } finally {
        await client.query('RESET search_path').catch(() => {})
        client.release()
    }
}

const slots = (pet, offer, extra = '') => request(`/bookings/slots?provider_service_id=${offer}&pet_id=${pet}&date=${date}${extra}`)
const book = (pet, offer, scheduledAt = at('09:00')) => request('/bookings', 'POST', {
    pet_id: pet, provider_service_id: offer, scheduled_at: scheduledAt, customer_location: 'Endereço fictício — teste 074',
})
const search = async (extra = {}) => {
    const query = new URLSearchParams({ address: 'Endereço do tutor', ...point, ...extra })
    return ok(await request(`/providers/coverage?${query}`)).providers
}
const found = (providers, id) => providers.find(item => item.provider_id === id)

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const petPhoto = { name: 'mia.png', mime_type: 'image/png', size: Buffer.from(png, 'base64').length, base64: png }
const petBody = (overrides = {}) => ({
    name: 'Mia', species: 'cat', breed: 'SRD', age_years: 3, weight_kg: 4.2, vaccination_status: 'up_to_date', ...overrides,
})
const offerBody = (overrides = {}) => ({
    custom_name: 'Banho a seco', category_id: ids.category, professional_type_id: ids.type,
    description: 'Banho sem água', is_active: true, species: ['dog', 'cat'],
    prices: { small: 70, medium: 90, large: 120, cat: 60 },
    durations_minutes: { small: 30, medium: 45, large: 60, cat: 40 },
    ...overrides,
})
const saveMenu = offer => request('/providers/menu', 'PUT', { offers: [offer] }, tokens.bothPro)
const customOffer = menu => menu.offers.find(offer => offer.custom_name === 'Banho a seco')
const clearCustom = () => pool.query("DELETE FROM provider_services WHERE provider_id = $1 AND custom_name = 'Banho a seco'", [ids.bothProvider])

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
    for (const name of files.filter(name => name < target)) await applyMigration(name)

    await pool.query(
        `INSERT INTO users(id, name, email, password, role, email_verified_at) VALUES
         ($1,'Tutora 074','tutor-${ids.tutor}@mygroomer.test','x','customer',NOW()),
         ($2,'Pro Cão','dog-${ids.dogPro}@mygroomer.test','x','provider',NOW()),
         ($3,'Pro Gato','cat-${ids.catPro}@mygroomer.test','x','provider',NOW()),
         ($4,'Pro Ambos','both-${ids.bothPro}@mygroomer.test','x','provider',NOW())`,
        [ids.tutor, ids.dogPro, ids.catPro, ids.bothPro],
    )
    await pool.query("INSERT INTO categories(id, name) VALUES ($1, 'Banho e tosa 074')", [ids.category])
    await pool.query("INSERT INTO professional_types(id, name, is_active) VALUES ($1, 'Groomer 074', true)", [ids.type])
    await pool.query("INSERT INTO services(id, name, category_id) VALUES ($1, 'Banho 074', $3), ($2, 'Tosa 074', $3)", [ids.service, ids.otherService, ids.category])
    for (const [provider, user] of [[ids.dogProvider, ids.dogPro], [ids.catProvider, ids.catPro], [ids.bothProvider, ids.bothPro]]) {
        await pool.query(
            `INSERT INTO providers(id, user_id, is_verified, travel_gap_minutes, manual_fit, base_latitude, base_longitude, radius_km)
             VALUES ($1,$2,true,30,false,$3,$4,8)`,
            [provider, user, point.latitude, point.longitude],
        )
        await pool.query('INSERT INTO provider_professional_types(provider_id, professional_type_id) VALUES ($1,$2)', [provider, ids.type])
        for (let weekday = 0; weekday < 7; weekday += 1) {
            await pool.query('INSERT INTO provider_weekdays(provider_id, weekday, start_minute, end_minute) VALUES ($1,$2,540,1080)', [provider, weekday])
        }
    }
    // Serviços e pets como a develop os grava antes da 038: sem espécie, e gato com porte.
    for (const [offer, provider, service, price] of [
        [ids.dogOffer, ids.dogProvider, ids.service, 50],
        [ids.catOffer, ids.catProvider, ids.service, 55],
        [ids.bothOffer, ids.bothProvider, ids.service, 70],
        [ids.bothDogOnly, ids.bothProvider, ids.otherService, 40],
    ]) {
        await pool.query(
            `INSERT INTO provider_services(id, provider_id, service_id, price, is_active, description, professional_type_id,
                price_small, price_medium, price_large, duration_small_minutes, duration_medium_minutes, duration_large_minutes)
             VALUES ($1,$2,$3,$4::numeric,true,'Serviço de teste',$5,$4::numeric,$4::numeric + 20,$4::numeric + 40,30,60,90)`,
            [offer, provider, service, price, ids.type],
        )
    }
    await pool.query(
        `INSERT INTO pets(id, owner_id, name, species, breed, size, age_years, weight_kg, photo_url) VALUES
         ($1,$4,'Rex','dog','SRD','small',2,8,$5), ($2,$4,'Mia','cat','SRD','medium',3,4,$5), ($3,$4,'Pipo','other','Coelho','small',1,2,$5)`,
        [ids.dog, ids.cat, ids.other, ids.tutor, photo],
    )
    for (const [id, pet, status, duration, price] of [
        [ids.oldCatBooking, ids.cat, 'confirmed', null, 77],
        [ids.recordedCatBooking, ids.cat, 'pending_confirmation', 45, 88],
        [ids.doneCatBooking, ids.cat, 'completed', null, 77],
        [ids.oldDogBooking, ids.dog, 'confirmed', null, 50],
        [ids.otherBooking, ids.other, 'confirmed', 50, 66],
    ]) {
        await pool.query(
            `INSERT INTO bookings(id, customer_id, pet_id, provider_service_id, scheduled_at, customer_location, booking_status, duration_minutes, service_price)
             VALUES ($1,$2,$3,$4,NOW() + INTERVAL '30 days','Endereço fictício',$5,$6,$7)`,
            [id, ids.tutor, pet, ids.dogOffer, status, duration, price],
        )
    }

    for (const name of files.filter(name => name >= target)) await applyMigration(name)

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
    for (const key of ['dogPro', 'catPro', 'bothPro']) tokens[key] = generateJwtToken({ id: ids[key], role: 'provider' })
})

beforeEach(async () => {
    await pool.query('DELETE FROM bookings WHERE NOT id = ANY($1::uuid[])', [
        [ids.oldCatBooking, ids.recordedCatBooking, ids.doneCatBooking, ids.oldDogBooking, ids.otherBooking],
    ])
    await clearCustom()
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

test('AC-06 e AC-09: a 038 deixa serviço antigo só para cão, tira o porte do gato e guarda a duração do pedido aberto', async () => {
    for (const id of [ids.dogOffer, ids.catOffer, ids.bothOffer]) {
        const offer = await row('provider_services', id)
        assert.deepEqual([offer.species, offer.price_cat, offer.duration_cat_minutes], [['dog'], null, null])
    }
    assert.equal((await row('pets', ids.cat)).size, null)
    assert.equal((await row('pets', ids.dog)).size, 'small')
    assert.equal((await row('pets', ids.other)).size, 'small')
    // Mia era de porte médio: 60 minutos.
    assert.equal((await row('bookings', ids.oldCatBooking)).duration_minutes, 60)
    assert.equal((await row('bookings', ids.recordedCatBooking)).duration_minutes, 45)
    assert.equal((await row('bookings', ids.doneCatBooking)).duration_minutes, null)
    assert.equal((await row('bookings', ids.oldDogBooking)).duration_minutes, null)
    // O banco também recusa os estados inválidos.
    await assert.rejects(pool.query("UPDATE pets SET size = 'small' WHERE id = $1", [ids.cat]), /pets_size_by_species/)
    await assert.rejects(pool.query('UPDATE pets SET size = NULL WHERE id = $1', [ids.dog]), /pets_size_by_species/)
    for (const species of ['{}', '{other}']) {
        await assert.rejects(pool.query('UPDATE provider_services SET species = $2 WHERE id = $1', [ids.dogOffer, species]), /provider_services_species_check/)
    }
})

test('AC-09: pedido de gato ou de outra espécie é reagendado com a duração e o preço gravados', async () => {
    for (const [id, pet, duration, price] of [[ids.oldCatBooking, ids.cat, 60, 77], [ids.recordedCatBooking, ids.cat, 45, 88], [ids.otherBooking, ids.other, 50, 66]]) {
        const original = (await row('bookings', id)).scheduled_at
        const open = ok(await request(
            `/bookings/slots?provider_service_id=${ids.dogOffer}&pet_id=${pet}&date=${date}&reschedule_booking_id=${id}`, 'GET', undefined, tokens.dogPro,
        ))
        assert.deepEqual([open.duration_minutes, open.price], [duration, price])
        ok(await request(`/bookings/${id}/schedule`, 'PATCH', { scheduled_at: open.slots[0] }, tokens.dogPro))
        const saved = await row('bookings', id)
        assert.deepEqual([saved.scheduled_at.toISOString(), saved.duration_minutes, Number(saved.service_price)], [open.slots[0], duration, price])
        await pool.query('UPDATE bookings SET scheduled_at = $2 WHERE id = $1', [id, original])
    }
})

test('AC-09: pedido de cão continua reagendável depois que o serviço passa a atender só gato', async () => {
    const created = ok(await book(ids.dog, ids.dogOffer)).booking
    const offer = await row('provider_services', ids.dogOffer)
    const open = () => request(
        `/bookings/slots?provider_service_id=${ids.dogOffer}&pet_id=${ids.dog}&date=${date}&reschedule_booking_id=${created.id}`, 'GET', undefined, tokens.dogPro,
    )
    try {
        // Enquanto o cardápio tem valores de cão, são eles que valem.
        await pool.query('UPDATE provider_services SET price_small = 58, duration_small_minutes = 40 WHERE id = $1', [ids.dogOffer])
        const current = ok(await open())
        assert.deepEqual([current.duration_minutes, current.price], [40, 58])
        await pool.query(
            `UPDATE provider_services SET species = '{cat}', price = 90, price_cat = 90, duration_cat_minutes = 75, price_small = NULL, price_medium = NULL,
                price_large = NULL, duration_small_minutes = NULL, duration_medium_minutes = NULL, duration_large_minutes = NULL WHERE id = $1`, [ids.dogOffer],
        )
        const kept = ok(await open())
        assert.deepEqual([kept.duration_minutes, kept.price], [30, 50])
        ok(await request(`/bookings/${created.id}/schedule`, 'PATCH', { scheduled_at: kept.slots.at(-1) }, tokens.dogPro))
        const saved = await row('bookings', created.id)
        assert.deepEqual([saved.scheduled_at.toISOString(), saved.duration_minutes, Number(saved.service_price)], [kept.slots.at(-1), 30, 50])
    } finally {
        await pool.query(
            `UPDATE provider_services SET species = $2, price = $3, price_cat = NULL, duration_cat_minutes = NULL, price_small = $4, price_medium = $5,
                price_large = $6, duration_small_minutes = $7, duration_medium_minutes = $8, duration_large_minutes = $9 WHERE id = $1`,
            [ids.dogOffer, offer.species, offer.price, offer.price_small, offer.price_medium, offer.price_large,
                offer.duration_small_minutes, offer.duration_medium_minutes, offer.duration_large_minutes],
        )
    }
})

test('AC-01 e AC-02: o cardápio grava as espécies e só exige os valores das marcadas', async () => {
    const both = customOffer(ok(await saveMenu(offerBody({ species: ['cat', 'dog'] }))))
    assert.deepEqual(both.species, ['dog', 'cat'])
    assert.deepEqual([both.prices.cat, both.durations_minutes.cat], [60, 40])
    assert.equal(Number((await row('provider_services', both.id)).price), 60)

    // Desmarcar gato guarda os valores e tira o preço dele do menor preço.
    const dogOnly = customOffer(ok(await saveMenu(offerBody({ id: both.id, species: ['dog'] }))))
    assert.deepEqual([dogOnly.species, dogOnly.prices.cat], [['dog'], 60])
    assert.equal(Number((await row('provider_services', both.id)).price), 70)

    const catOnly = customOffer(ok(await saveMenu(offerBody({
        id: both.id, species: ['cat'], prices: { cat: 95.5 }, durations_minutes: { cat: 50 },
    }))))
    assert.deepEqual([catOnly.species, catOnly.prices.small, catOnly.prices.cat], [['cat'], null, 95.5])
    assert.equal(Number((await row('provider_services', both.id)).price), 95.5)

    const before = await row('provider_services', both.id)
    for (const [overrides, message] of [
        [{ species: undefined }, 'Escolha ao menos uma espécie atendida.'],
        [{ species: [] }, 'Escolha ao menos uma espécie atendida.'],
        [{ species: [], is_active: false }, 'Escolha ao menos uma espécie atendida.'],
        [{ species: ['dog', 'dog'] }, 'Não repita a espécie'],
        [{ species: ['other'] }, 'Espécie inválida'],
        [{ prices: { small: 70, medium: 90, large: 120 } }, /para gato/],
        [{ durations_minutes: { small: 30, medium: 45, large: 60 } }, /para gato/],
        [{ prices: { cat: 60 } }, /porte/],
        [{ species: ['cat'], description: '' }, /para gato/],
        [{ prices: { small: 70, medium: 90, large: 120, cat: 0 } }, 'O preço deve ser maior que zero'],
        [{ prices: { small: 70, medium: 90, large: 120, cat: 10.555 } }, /duas casas decimais/],
        [{ durations_minutes: { small: 30, medium: 45, large: 60, cat: 0 } }, 'A duração deve ser de pelo menos 1 minuto'],
        [{ durations_minutes: { small: 30, medium: 45, large: 60, cat: 601 } }, 'A duração deve ser de no máximo 600 minutos'],
    ]) refused(await saveMenu(offerBody({ id: both.id, ...overrides })), 400, message)
    assert.deepEqual(await row('provider_services', both.id), before)

    // Rascunho inativo pode ficar incompleto, mas não sem espécie.
    ok(await saveMenu(offerBody({ id: both.id, is_active: false, species: ['cat'], prices: {}, durations_minutes: {} })))
})

test('AC-02: a rota antiga de serviço também exige a espécie', async () => {
    const service = randomUUID()
    await pool.query("INSERT INTO services(id, name, category_id) VALUES ($1, 'Avulso 074', $2)", [service, ids.category])
    refused(await request('/providers', 'POST', { service_id: service, price: 80 }, tokens.dogPro), 400, 'Escolha ao menos uma espécie atendida.')
    const created = ok(await request('/providers', 'POST', { service_id: service, price: 80, species: ['cat'] }, tokens.dogPro))
    // Sem preço e duração de gato, o serviço nasce inativo: o cardápio exige os valores para ativar.
    assert.deepEqual([created.species, created.is_active], [['cat'], false])
    await pool.query('DELETE FROM provider_services WHERE id = $1', [created.id])
})

const publishCats = async () => {
    await pool.query("UPDATE provider_services SET species = '{cat}', price_cat = 90, duration_cat_minutes = 75, price = 90 WHERE id = $1", [ids.catOffer])
    await pool.query("UPDATE provider_services SET species = '{dog,cat}', price_cat = 65, duration_cat_minutes = 45, price = 65 WHERE id = $1", [ids.bothOffer])
}

test('AC-03: a busca filtra pela espécie no mesmo serviço e devolve o preço dela', async () => {
    await publishCats()
    const all = await search()
    assert.deepEqual([ids.dogProvider, ids.catProvider, ids.bothProvider].map(id => Boolean(found(all, id))), [true, true, true])
    assert.equal(found(all, ids.bothProvider).price, 40)
    assert.deepEqual(found(all, ids.bothProvider).services.find(item => item.id === ids.bothOffer).species, ['dog', 'cat'])

    const cats = await search({ species: 'cat' })
    assert.deepEqual([ids.dogProvider, ids.catProvider, ids.bothProvider].map(id => Boolean(found(cats, id))), [false, true, true])
    assert.equal(found(cats, ids.catProvider).price, 90)
    assert.equal(found(cats, ids.bothProvider).price, 65)
    assert.deepEqual(found(cats, ids.bothProvider).services.map(item => item.id), [ids.bothOffer])

    const dogs = await search({ species: 'dog' })
    assert.deepEqual([ids.dogProvider, ids.catProvider, ids.bothProvider].map(id => Boolean(found(dogs, id))), [true, false, true])
    assert.equal(found(dogs, ids.bothProvider).services.find(item => item.id === ids.bothOffer).price, 70)

    // Atende gato em outro serviço, não neste.
    assert.equal(Boolean(found(await search({ species: 'cat', service_id: ids.otherService }), ids.bothProvider)), false)
    assert.equal(Boolean(found(await search({ species: 'dog', service_id: ids.otherService }), ids.bothProvider)), true)
    assert.equal(found(await search({ species: 'cat', service_id: ids.service }), ids.bothProvider).price, 65)

    for (const species of ['other', 'bird']) {
        const query = new URLSearchParams({ address: 'Endereço do tutor', ...point, species })
        refused(await request(`/providers/coverage?${query}`), 400, 'Espécie inválida')
    }
    assert.equal((await search({ species: '' })).length, all.length)
})

test('AC-05: o perfil público traz as espécies e o preço de cada uma', async () => {
    await publishCats()
    const services = ok(await request(`/providers/${ids.bothOffer}/profile`)).services
    const both = services.find(item => item.id === ids.bothOffer)
    assert.deepEqual([both.species, both.price, both.price_from], [['dog', 'cat'], 65, { dog: 70, cat: 65 }])
    const dogOnly = services.find(item => item.id === ids.bothDogOnly)
    assert.deepEqual([dogOnly.species, dogOnly.price_from], [['dog'], { dog: 40, cat: null }])
    const own = ok(await request('/providers/me/public-profile', 'GET', undefined, tokens.catPro)).services
    assert.deepEqual(own.map(item => [item.species, item.price_from]), [[['cat'], { dog: null, cat: 90 }]])
})

test('AC-04 e AC-08: horários e pedido recusam espécie não atendida com 422, sem criar pedido', async () => {
    await publishCats()
    const total = async () => Number((await pool.query('SELECT COUNT(*) FROM bookings')).rows[0].count)
    const before = await total()
    for (const [pet, offer, message] of [
        [ids.cat, ids.dogOffer, 'Este serviço não atende gatos.'],
        [ids.cat, ids.bothDogOnly, 'Este serviço não atende gatos.'],
        [ids.dog, ids.catOffer, 'Este serviço não atende cães.'],
        [ids.other, ids.dogOffer, 'Por enquanto, os agendamentos são só para cães e gatos.'],
        [ids.other, ids.bothOffer, 'Por enquanto, os agendamentos são só para cães e gatos.'],
    ]) {
        refused(await slots(pet, offer), 422, message)
        refused(await book(pet, offer), 422, message)
    }
    assert.equal(await total(), before)
    // Só o profissional reagenda: o tutor não usa esse parâmetro para escapar da regra.
    assert.equal((await slots(ids.cat, ids.dogOffer, `&reschedule_booking_id=${ids.recordedCatBooking}`)).status, 403)
})

test('AC-04: pedido que será recusado pela espécie não consulta o mapa', async () => {
    const { locateBookingPlace } = require('../dist/modules/provider/service-area.service')
    await pool.query(
        `INSERT INTO provider_service_areas(provider_id, kind, mode, name, city, state, name_key, city_key)
         VALUES ($1,'city','include','Cidade 074','Cidade 074','RS','cidade 074','cidade 074')`, [ids.dogProvider],
    )
    const realFetch = global.fetch
    let calls = 0
    global.fetch = async () => { calls += 1; return Response.json({ results: [] }) }
    try {
        for (const [petId, expected] of [[ids.cat, 0], [ids.other, 0], [ids.dog, 1]]) {
            await locateBookingPlace({ providerServiceId: ids.dogOffer, petId, customerId: ids.tutor }, { latitude: -11.7474, longitude: -51.7474 })
            assert.equal(calls, expected)
        }
    } finally {
        global.fetch = realFetch
        await pool.query('DELETE FROM provider_service_areas WHERE provider_id = $1', [ids.dogProvider])
    }
})

test('AC-07: gato agenda com o preço e a duração próprios; cão segue pelo porte', async () => {
    await publishCats()
    for (const [pet, duration, price] of [[ids.cat, 45, 65], [ids.dog, 30, 70]]) {
        const open = ok(await slots(pet, ids.bothOffer))
        assert.deepEqual([open.duration_minutes, open.price], [duration, price])
        const created = ok(await book(pet, ids.bothOffer, open.slots.at(-1))).booking
        assert.deepEqual([created.duration_minutes, created.price], [duration, price])
        assert.equal(created.pet_size, pet === ids.cat ? null : 'small')
    }
    await pool.query('UPDATE provider_services SET duration_cat_minutes = NULL WHERE id = $1', [ids.catOffer])
    refused(await slots(ids.cat, ids.catOffer), 409, /para este pet\.$/)
})

test('AC-07: gato é gravado sem porte, e trocar para cão exige o porte', async () => {
    const created = ok(await request('/pets', 'POST', petBody({ photo: petPhoto })))
    assert.equal(created.size, null)
    // O app já instalado ainda envia o porte.
    assert.equal(ok(await request(`/pets/${created.id}`, 'PATCH', petBody({ size: 'large' }))).size, null)
    for (const species of ['dog', 'other']) {
        refused(await request(`/pets/${created.id}`, 'PATCH', petBody({ species })), 400, 'Informe o porte')
        refused(await request(`/pets/${created.id}`, 'PATCH', petBody({ species, size: null })), 400, 'Informe o porte')
    }
    assert.equal((await row('pets', created.id)).species, 'cat')
    assert.equal(ok(await request(`/pets/${created.id}`, 'PATCH', petBody({ species: 'dog', size: 'medium' }))).size, 'medium')
    assert.equal(ok(await request(`/pets/${created.id}`, 'PATCH', petBody())).size, null)
    // Os erros continuam chegando juntos.
    const several = await request('/pets', 'POST', { ...petBody({ species: 'dog', photo: petPhoto }), name: '' })
    assert.deepEqual(several.body.errors.map(error => error.field).sort(), ['name', 'size'])
    await pool.query('DELETE FROM pets WHERE id = $1', [created.id])
})
