// Plano 038: área de atendimento com PostgreSQL e API reais. Os lugares do tutor vêm do cache de geocodificação,
// preenchido aqui, para o resultado não depender do mapa externo.
require('dotenv').config({ quiet: true })
const { test, before, beforeEach, after } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { Pool } = require('pg')
const { hash } = require('bcrypt')
const { distanceKm, estimateTravelMinutes } = require('../dist/modules/provider/travel-estimate')

const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const base = 'http://127.0.0.1:3000/api/v1'
const ids = Object.fromEntries(['tutor', 'professional', 'provider', 'offer', 'pet'].map(key => [key, randomUUID()]))
const emails = { tutor: `area-tutor-${ids.tutor}@mygroomer.test`, professional: `area-pro-${ids.professional}@mygroomer.test` }
const name = `Fixture 038 ${ids.provider.slice(0, 8)}`
const service = '10000000-0000-4000-8000-000000000005'

// 1 grau de latitude ≈ 111,2 km. O centro fica longe dos dados de demonstração.
const center = { latitude: -10.1234, longitude: -50.4321 }
const north = km => ({ latitude: Number((center.latitude + km / 111.195).toFixed(4)), longitude: center.longitude })
const points = {
    near: { ...north(1), districts: ['Centro Fixture', 'Vila Menor'], city: 'Cidade Fixture', state: 'TO' },
    nearOther: { ...north(2), districts: ['Bairro Vizinho'], city: 'Cidade Fixture', state: 'TO' },
    nearUnnamed: { ...north(3), districts: [], city: 'Cidade Fixture', state: 'TO' },
    far: { ...north(30), districts: ['Bairro Longe'], city: 'Cidade Fixture', state: 'TO' },
    otherCity: { ...north(60), districts: ['Centro'], city: 'Outra Cidade', state: 'TO' },
}
const area = (kind, mode, itemName, city = 'Cidade Fixture', state = 'TO') => ({ kind, mode, name: itemName, city, state })

let tutor
let professional

const request = async (route, method = 'GET', body, token = tutor) => {
    const response = await fetch(base + route, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
    })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : {} }
}

const location = (overrides = {}) => ({
    address: 'Rua Secreta 123, Cidade Fixture', postal_code: '77000-000', complement: 'Casa 9', ...center,
    radius_enabled: true, radius_km: 5, areas: [], travel_fee_mode: 'included', ...overrides,
})
const save = overrides => request('/providers/service-location', 'PUT', location(overrides), professional)
const mustSave = async overrides => {
    const saved = await save(overrides)
    assert.equal(saved.status, 200, JSON.stringify(saved.body))
    return saved.body.data
}
const search = async (point, address = 'Endereço do tutor') => {
    const query = new URLSearchParams({ address, latitude: point.latitude, longitude: point.longitude, q: name })
    const found = await request(`/providers/coverage?${query}`)
    assert.equal(found.status, 200, JSON.stringify(found.body))
    return found.body.data.providers
}
const listed = async (point, address) => (await search(point, address)).some(item => item.provider_id === ids.provider)

const future = new Date(Date.now() + 10 * 86400000)
const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(future)
const slots = point => {
    const query = new URLSearchParams({
        provider_service_id: ids.offer, pet_id: ids.pet, date,
        ...(point ? { customer_latitude: point.latitude, customer_longitude: point.longitude } : {}),
    })
    return request(`/bookings/slots?${query}`)
}
const book = async point => {
    const open = await slots(point)
    assert.equal(open.status, 200, JSON.stringify(open.body))
    const created = await request('/bookings', 'POST', {
        pet_id: ids.pet, provider_service_id: ids.offer, scheduled_at: open.body.data.slots[0],
        customer_location: 'Endereço do tutor',
        ...(point ? { customer_latitude: point.latitude, customer_longitude: point.longitude } : {}),
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    return created.body.data.booking
}
const clearBookings = () => pool.query('DELETE FROM bookings WHERE provider_service_id = $1', [ids.offer])

before(async () => {
    assert.equal(process.env.LOCAL_TEST_MODE, 'true')
    const url = new URL(process.env.DATABASE_URL)
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.pathname === '/mygroomer_dev', 'Refusing nonlocal database')
    const password = await hash('admin', 10)
    await pool.query(`INSERT INTO users(id, name, email, password, role, email_verified_at)
        VALUES ($1,'Tutor 038',$2,$5,'customer',NOW()), ($3,$6,$4,$5,'provider',NOW())`,
    [ids.tutor, emails.tutor, ids.professional, emails.professional, password, name])
    await pool.query(`INSERT INTO providers(id, user_id, is_verified, travel_gap_minutes, travel_mode, manual_fit)
        VALUES ($1,$2,true,30,'vehicle',false)`, [ids.provider, ids.professional])
    for (let weekday = 0; weekday < 7; weekday += 1) {
        await pool.query('INSERT INTO provider_weekdays(provider_id, weekday, start_minute, end_minute) VALUES ($1,$2,540,1080)', [ids.provider, weekday])
    }
    await pool.query(`INSERT INTO provider_services(id, provider_id, service_id, price, is_active, price_small, duration_small_minutes)
        VALUES ($1,$2,$3,50,true,50,30)`, [ids.offer, ids.provider, service])
    await pool.query(`INSERT INTO pets(id, owner_id, name, species, breed, size, age_years, weight_kg, photo_url)
        VALUES ($1,$2,'Pet 038','dog','SRD','small',2,6.5,'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7')`, [ids.pet, ids.tutor])
    const places = [...Object.values(points), { ...center, districts: ['Bairro da Base', 'Vila da Base'], city: 'Cidade Fixture', state: 'TO' }]
    for (const place of places) {
        await pool.query(`INSERT INTO geocode_place_cache(latitude, longitude, districts, city, state) VALUES ($1,$2,$3,$4,$5)
            ON CONFLICT (latitude, longitude) DO UPDATE SET districts = EXCLUDED.districts, city = EXCLUDED.city, state = EXCLUDED.state, created_at = NOW()`,
        [place.latitude, place.longitude, place.districts, place.city, place.state])
    }
    const sign = async email => {
        const session = await request('/auth/login', 'POST', { email, password: 'admin' }, null)
        assert.equal(session.status, 200)
        return session.body.token
    }
    tutor = await sign(emails.tutor)
    professional = await sign(emails.professional)
})

beforeEach(clearBookings)

after(async () => {
    await clearBookings()
    await pool.query('DELETE FROM pets WHERE id = $1', [ids.pet])
    await pool.query('DELETE FROM provider_services WHERE id = $1', [ids.offer])
    await pool.query('DELETE FROM providers WHERE id = $1', [ids.provider])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ids.tutor, ids.professional]])
    await pool.query("DELETE FROM geocode_place_cache WHERE city IN ('Cidade Fixture', 'Outra Cidade')")
    await pool.end()
})

test('AC-01: items are saved once, replaced as a whole and kept when the list is absent', async () => {
    const saved = await mustSave({ areas: [
        area('city', 'include', 'Outra Cidade', 'Outra Cidade'),
        area('district', 'include', 'Bairro Longe'),
        area('district', 'include', 'BAIRRO LONGE', 'cidade fixture'),
        area('district', 'exclude', 'Bairro Vizinho'),
    ] })
    assert.equal(saved.areas.length, 3)
    const read = (await request('/providers/service-location', 'GET', undefined, professional)).body.data
    assert.deepEqual(read, saved)
    assert.deepEqual(Object.keys(read.areas[0]).sort(), ['city', 'id', 'kind', 'mode', 'name', 'state'])
    assert.equal((await mustSave({ areas: undefined })).areas.length, 3)
    assert.deepEqual((await mustSave({ areas: [area('district', 'exclude', 'Bairro Vizinho')] })).areas.map(item => item.name), ['Bairro Vizinho'])
    assert.deepEqual((await mustSave({ areas: [] })).areas, [])
})

test('AC-02 and AC-03: the radius switches off, keeps its value and refuses an empty area', async () => {
    await mustSave({ radius_km: 8 })
    const before = (await request('/providers/service-location', 'GET', undefined, professional)).body.data
    for (const refused of [
        { radius_km: null },
        { radius_enabled: false, areas: [] },
        { radius_enabled: false, areas: [area('district', 'exclude', 'Bairro Longe')] },
        { areas: [area('district', 'include', 'Bairro Longe', 'Cidade Fixture', 'ZZ')] },
        { areas: [area('district', 'include', 'Bairro Longe'), area('district', 'exclude', 'bairro longe')] },
    ]) assert.equal((await save(refused)).status, 400, JSON.stringify(refused))
    assert.deepEqual((await request('/providers/service-location', 'GET', undefined, professional)).body.data, before)

    const off = await mustSave({ radius_enabled: false, radius_km: null, areas: [area('district', 'include', 'Bairro Longe')] })
    assert.equal(off.radius_enabled, false)
    assert.equal(off.radius_km, 8)
    // App anterior ao plano, sem a chave e sem a lista: não religa o raio nem apaga a lista.
    const old = await mustSave({ radius_enabled: undefined, areas: undefined, radius_km: 3 })
    assert.deepEqual([old.radius_enabled, old.radius_km, old.areas.length], [false, 3, 1])
    assert.equal((await save({ postal_code: null })).status, 400)
})

test('only the owner reads and changes the area; suggestions are for professionals', async () => {
    assert.equal((await request('/providers/service-location', 'PUT', location(), tutor)).status, 404)
    assert.equal((await request('/providers/area-suggestions?q=Moema', 'GET', undefined, tutor)).status, 404)
    assert.equal((await request('/providers/area-suggestions?q=Moema', 'GET', undefined, null)).status, 401)
    assert.equal((await request('/providers/area-suggestions?q=Mo', 'GET', undefined, professional)).status, 400)
})

test('AC-04 and AC-06: radius, city and district list the professional; text alone does not', async () => {
    await mustSave()
    assert.equal(await listed(points.near), true)
    assert.equal(await listed(points.far), false)
    assert.equal(await listed(points.otherCity), false)

    await mustSave({ areas: [area('district', 'include', 'bairro lônge')] })
    assert.equal(await listed(points.far), true)
    assert.equal(await listed(points.otherCity, 'Rua A, Cidade Fixture, Bairro Longe'), false)

    await mustSave({ areas: [area('city', 'include', 'Outra Cidade', 'Outra Cidade')] })
    assert.equal(await listed(points.otherCity), true)
    assert.equal(await listed(points.far, 'Rua B, Outra Cidade'), false)
})

test('AC-05: an excluded district hides the professional inside the radius and an included city', async () => {
    await mustSave({ areas: [area('city', 'include', 'Cidade Fixture'), area('district', 'exclude', 'Centro Fixture')] })
    assert.equal(await listed(points.near), false)
    assert.equal(await listed(points.nearOther), true)
    assert.equal(await listed(points.far), true)
    // Subdivisão do bairro também exclui.
    await mustSave({ areas: [area('district', 'exclude', 'Vila Menor')] })
    assert.equal(await listed(points.near), false)
})

test('AC-07: with the radius off only the list counts', async () => {
    await mustSave({ radius_enabled: false, areas: [area('district', 'include', 'Bairro Longe')] })
    assert.equal(await listed(points.near), false)
    const [found] = await search(points.far)
    assert.equal(found.provider_id, ids.provider)
    assert.equal(found.radius_km, null)
    assert.ok(Math.abs(found.distance_km - 30) < 0.2)
})

test('AC-08: an unidentified district hides only who excluded one in that city', async () => {
    await mustSave()
    assert.equal(await listed(points.nearUnnamed), true)
    await mustSave({ areas: [area('district', 'exclude', 'Centro', 'Outra Cidade')] })
    assert.equal(await listed(points.nearUnnamed), true)
    await mustSave({ areas: [area('district', 'exclude', 'Centro Fixture')] })
    assert.equal(await listed(points.nearUnnamed), false)
})

test('AC-08: an unknown city hides who has any exclusion, and the search still answers', async () => {
    // Fora da caixa do Brasil a API não consulta o mapa: cidade e bairro ficam desconhecidos.
    const abroad = { latitude: 6.5, longitude: -60 }
    await mustSave({ areas: [area('district', 'exclude', 'Centro Fixture')] })
    await pool.query('UPDATE providers SET base_latitude = $2, base_longitude = $3 WHERE id = $1', [ids.provider, abroad.latitude, abroad.longitude])
    assert.equal(await listed(abroad), false)
    await pool.query('DELETE FROM provider_service_areas WHERE provider_id = $1', [ids.provider])
    assert.equal(await listed(abroad), true)
})

test('AC-08 and AC-12: geocoder failures, postal code and saved place', async () => {
    const { locatePlace, locateTypedPlace } = require('../dist/modules/provider/place.service')
    const { connectDB, getPool } = require('../dist/config/database.config')
    await connectDB()
    const realFetch = global.fetch
    try {
        const unknown = { districts: [], city: null, state: null }
        let calls = 0
        const failures = [async () => { throw new Error('offline') }, async () => new Response('{}', { status: 429 }), async () => Response.json({ results: [] })]
        for (const [index, failure] of failures.entries()) {
            global.fetch = async () => { calls += 1; return failure() }
            assert.deepEqual(await locatePlace(-11.2 - index, -51.1111), unknown)
            assert.deepEqual(await locatePlace(-11.2 - index, -51.1111), unknown)
            assert.equal(calls, index + 1, 'a repeated search does not ask the map again')
        }
        global.fetch = failures[0]
        assert.deepEqual(await locatePlace(-11.1111, -51.1111), unknown)
        let asked
        global.fetch = async url => {
            asked = new URL(url)
            return Response.json({ results: [{ city: 'Cidade Fixture', suburb: 'Bairro X', district: 'Cidade Fixture', iso3166_2: 'BR-TO', distance: 12 }] })
        }
        const place = { districts: ['Bairro X'], city: 'Cidade Fixture', state: 'TO' }
        assert.deepEqual(await locatePlace(-11.1111, -51.1111, { retry: true }), place)
        assert.equal(asked.searchParams.get('type'), 'street')
        // A segunda leitura vem do cache.
        global.fetch = async () => { throw new Error('should not be called') }
        assert.deepEqual(await locatePlace(-11.11112, -51.11108), place)

        // Texto com CEP: soma o bairro do ViaCEP ao do mapa; de outra cidade, não.
        const viaCep = (bairro, localidade) => async url => {
            assert.match(String(url), /viacep/)
            return Response.json({ cep: '77000-000', logradouro: 'Rua', bairro, localidade, uf: 'TO' })
        }
        global.fetch = viaCep('Bairro do CEP', 'Cidade Fixture')
        assert.deepEqual((await locateTypedPlace('Rua, 77000-000', -11.1111, -51.1111)).districts, ['Bairro X', 'Bairro do CEP'])
        global.fetch = viaCep('Bairro do CEP', 'Outra Cidade')
        assert.deepEqual((await locateTypedPlace('Rua, 77000-000', -11.1111, -51.1111)).districts, ['Bairro X'])
        global.fetch = failures[0]
        assert.deepEqual(await locateTypedPlace('Rua, 77000-000', -11.1111, -51.1111), place)

        // Mapa fora ao salvar: o mesmo ponto conserva o lugar público; um ponto novo fica sem lugar.
        const { writeServiceLocation } = require('../dist/modules/provider/service-location.service')
        const { readServiceAreas } = require('../dist/modules/provider/service-area.service')
        const base = async () => (await pool.query('SELECT base_district, base_city, base_state FROM providers WHERE id = $1', [ids.provider])).rows[0]
        const spot = { latitude: -11.3333, longitude: -51.3333 }
        const input = { ...location(spot), postal_code: '77000000', areas: undefined }
        const areas = await readServiceAreas(ids.provider)
        await writeServiceLocation(ids.provider, input)
        assert.deepEqual(await base(), { base_district: null, base_city: null, base_state: null })
        await pool.query("UPDATE providers SET base_district = 'Bairro X', base_city = 'Cidade Fixture', base_state = 'TO' WHERE id = $1", [ids.provider])
        await writeServiceLocation(ids.provider, input)
        assert.deepEqual(await base(), { base_district: 'Bairro X', base_city: 'Cidade Fixture', base_state: 'TO' })
        await writeServiceLocation(ids.provider, { ...input, latitude: -11.4444 })
        assert.deepEqual(await base(), { base_district: null, base_city: null, base_state: null })
        assert.deepEqual(await readServiceAreas(ids.provider), areas)

        // Só quem aparece na busca, e só pedido que pode ser aceito, consulta o mapa.
        const { listProvidersServing, locateBookingPlace } = require('../dist/modules/provider/service-area.service')
        await writeServiceLocation(ids.provider, { ...input, areas: [area('district', 'include', 'Bairro X')] })
        const others = (await pool.query(`SELECT 1 FROM provider_service_areas a JOIN providers p ON p.id = a.provider_id JOIN users u ON u.id = p.user_id
            WHERE p.id <> $1 AND p.is_verified AND u.suspended_at IS NULL AND EXISTS (SELECT 1 FROM provider_services s WHERE s.provider_id = p.id AND s.is_active) LIMIT 1`, [ids.provider])).rowCount
        const searchCalls = async () => {
            let located = 0
            const served = await listProvidersServing(spot, async () => { located += 1; return place })
            return { located, served: served.includes(ids.provider) }
        }
        const order = { providerServiceId: ids.offer, petId: ids.pet, customerId: ids.tutor }
        const orderCalls = async (request, latitude) => {
            let located = 0
            global.fetch = async () => { located += 1; throw new Error('offline') }
            assert.deepEqual(await locateBookingPlace(request, { latitude, longitude: -51.7777 }), unknown)
            return located
        }
        assert.deepEqual(await searchCalls(), { located: 1, served: true })
        assert.equal(await orderCalls(order, -11.5), 1)
        assert.equal(await orderCalls({ ...order, petId: randomUUID() }, -11.6), 0, 'unknown pet')
        assert.equal(await orderCalls({ ...order, customerId: ids.professional }, -11.7), 0, 'pet of someone else')
        const hidden = [
            ['UPDATE providers SET is_verified = false WHERE id = $1', 'UPDATE providers SET is_verified = true WHERE id = $1', ids.provider],
            ['UPDATE provider_services SET is_active = false WHERE id = $1', 'UPDATE provider_services SET is_active = true WHERE id = $1', ids.offer],
            ["UPDATE users SET suspended_at = NOW(), suspension_reason = 'Fixture 038' WHERE id = $1", 'UPDATE users SET suspended_at = NULL, suspension_reason = NULL WHERE id = $1', ids.professional],
        ]
        for (const [index, [hide, restore, id]] of hidden.entries()) {
            await pool.query(hide, [id])
            assert.deepEqual(await searchCalls(), { located: others, served: false }, hide)
            if (index < 2) assert.equal(await orderCalls(order, -11.8 - index / 10), 0, hide)
            await pool.query(restore, [id])
        }
    } finally {
        global.fetch = realFetch
        await getPool().end()
    }
})

test('AC-09: an address in an included city uses the estimated travel time', async () => {
    await mustSave({ areas: [area('city', 'include', 'Outra Cidade', 'Outra Cidade')] })
    const expected = estimateTravelMinutes(distanceKm(center, points.otherCity), 'vehicle')
    const open = await slots(points.otherCity)
    assert.equal(open.status, 200)
    assert.ok(open.body.data.slots.length > 0)
    assert.equal(open.body.data.travel_minutes, expected)
    const booking = await book(points.otherCity)
    const stored = await pool.query('SELECT travel_minutes, area_status FROM bookings WHERE id = $1', [booking.id])
    assert.deepEqual(stored.rows[0], { travel_minutes: expected, area_status: 'inside' })
})

test('AC-10: the request keeps the area status and only the professional reads it', async () => {
    const cases = [
        [points.near, [], 'inside'],
        [points.otherCity, [], 'outside'],
        [points.near, [area('district', 'exclude', 'Centro Fixture')], 'outside'],
        [points.nearUnnamed, [area('district', 'exclude', 'Centro Fixture')], 'unknown'],
        [null, [], 'unknown'],
    ]
    for (const [point, areas, expected] of cases) {
        await clearBookings()
        await mustSave({ areas })
        const booking = await book(point)
        assert.equal('area_status' in booking, false)

        const detail = await request(`/bookings/${booking.id}`, 'GET', undefined, professional)
        assert.equal(detail.body.data.area_status, expected)
        const requests = await request('/providers/requests?group=pending', 'GET', undefined, professional)
        assert.equal(requests.body.data.requests.find(item => item.id === booking.id).area_status, expected)

        const own = await request(`/bookings/${booking.id}`)
        const list = await request('/bookings?limit=50')
        assert.equal(own.status, 200)
        assert.equal(JSON.stringify([own.body, list.body]).includes('area_status'), false)

        // A situação não muda quando a área muda depois.
        await mustSave({ radius_km: 10, areas: [area('city', 'include', 'Outra Cidade', 'Outra Cidade')] })
        assert.equal((await request(`/bookings/${booking.id}`, 'GET', undefined, professional)).body.data.area_status, expected)
        const cancelled = await request(`/bookings/${booking.id}/status`, 'PATCH', { booking_status: 'cancelled' })
        assert.equal(JSON.stringify(cancelled.body).includes('area_status'), false)
    }
})

test('AC-10: an address outside the area can still be accepted', async () => {
    await mustSave()
    const booking = await book(points.otherCity)
    const accepted = await request(`/bookings/${booking.id}/status`, 'PATCH', { booking_status: 'confirmed' }, professional)
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body))
})

test('AC-11 and AC-12: the public profile shows radius, inclusions and place, never address or exclusions', async () => {
    await mustSave({ areas: [
        area('city', 'include', 'Outra Cidade', 'Outra Cidade'),
        area('district', 'include', 'Bairro Longe'),
        area('district', 'exclude', 'Bairro Vizinho'),
    ] })
    const profile = await request(`/providers/${ids.offer}/profile`)
    assert.equal(profile.status, 200)
    assert.deepEqual(profile.body.data.area, {
        radius_km: 5, district: 'Bairro da Base', city: 'Cidade Fixture', state: 'TO',
        included: [
            { kind: 'city', name: 'Outra Cidade', city: 'Outra Cidade', state: 'TO' },
            { kind: 'district', name: 'Bairro Longe', city: 'Cidade Fixture', state: 'TO' },
        ],
    })
    const own = await request('/providers/me/public-profile', 'GET', undefined, professional)
    const search = await request(`/providers/coverage?${new URLSearchParams({ address: 'Perto', latitude: points.near.latitude, longitude: points.near.longitude, q: name })}`)
    assert.equal(search.body.data.providers.length, 1)
    for (const secret of ['Rua Secreta', '77000', 'Casa 9', 'Vizinho', 'exclude', String(center.latitude), 'base_']) {
        assert.equal(JSON.stringify([profile.body, own.body, search.body]).includes(secret), false, secret)
    }

    await mustSave({ radius_enabled: false, areas: [area('district', 'include', 'Bairro Longe')] })
    const off = (await request(`/providers/${ids.offer}/profile`)).body.data.area
    assert.equal(off.radius_km, null)
    assert.equal(off.included.length, 1)
})
