require('dotenv').config({ quiet: true })
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { Pool } = require('pg')
const { createIsolatedProvider } = require('./helpers/isolated-provider.cjs')

const base = 'http://127.0.0.1:3000/api/v1'
const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const password = 'admin'
const customName = 'Hidratação perfil'
let tutor
let groomer
// Profissional próprio deste arquivo: o teste altera regras, preços, taxa e cardápio, e o
// groomer de demonstração é dado de uso do app. O cleanup do helper apaga tudo no after.
let fixture
let providerId
let banhoId
let tosaId

const request = async (route, method = 'GET', body, token) => {
    const response = await fetch(base + route, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
    })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : {} }
}

const login = async email => {
    const result = await request('/auth/login', 'POST', { email, password })
    assert.equal(result.status, 200, email)
    return result.body.token
}

before(async () => {
    assert.equal(process.env.LOCAL_TEST_MODE, 'true', 'Test requires the explicitly configured local environment')
    const url = new URL(process.env.DATABASE_URL)
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.pathname === '/mygroomer_dev', 'Refusing nonlocal database')
    fixture = await createIsolatedProvider(pool, { label: 'Perfil' })
    providerId = fixture.providerId
    banhoId = fixture.offers.banho
    tosaId = fixture.offers.tosa
    tutor = await login('tutor@email.com')
    groomer = await login(fixture.email)
})

after(async () => {
    if (fixture) {
        await pool.query('DELETE FROM provider_services WHERE provider_id = $1 AND custom_name = $2', [providerId, customName])
        await fixture.cleanup()
    }
    await pool.end()
})

test('public profile lists active services, base price, reputation and attendance rules', async () => {
    const anonymous = await request(`/providers/${banhoId}/profile`)
    assert.equal(anonymous.status, 401)

    const missing = await request(`/providers/${crypto.randomUUID()}/profile`, 'GET', undefined, tutor)
    assert.equal(missing.status, 404)

    const invalid = await request('/providers/nao-e-uuid/profile', 'GET', undefined, tutor)
    assert.equal(invalid.status, 400)

    await pool.query('UPDATE providers SET attendance_rules = $2 WHERE id = $1', [providerId, 'Cães apenas, com o tutor presente.'])
    await pool.query('UPDATE provider_services SET price_large = 999 WHERE id = $1', [banhoId])

    const profile = await request(`/providers/${banhoId}/profile`, 'GET', undefined, tutor)
    assert.equal(profile.status, 200)
    const data = profile.body.data
    assert.equal(data.provider_id, providerId)
    assert.equal(data.name, fixture.name)
    assert.equal(data.is_verified, true)
    assert.equal(Number(data.average_rating), 5)
    assert.equal(data.review_count, 1)
    assert.equal(data.attendance_rules, 'Cães apenas, com o tutor presente.')
    assert.equal(data.base_address, undefined)
    assert.equal(data.momo_number, undefined)
    assert.equal(data.bank_account_number, undefined)
    // user_id é público de propósito: o app lista as avaliações do profissional por ele.
    assert.equal(data.user_id, fixture.userId)

    const names = data.services.map(service => service.name)
    assert.ok(names.includes(fixture.services.banho.name))
    assert.ok(names.includes(fixture.services.tosa.name))
    assert.ok(names.includes(fixture.services.combo.name))
    const banho = data.services.find(service => service.name === fixture.services.banho.name)
    assert.equal(banho.id, banhoId)
    assert.equal(banho.price, fixture.services.banho.price)

    await pool.query(`UPDATE providers SET attendance_rules = '   ' WHERE id = $1`, [providerId])
    const blank = await request(`/providers/${banhoId}/profile`, 'GET', undefined, tutor)
    assert.equal(blank.status, 200)
    assert.equal(blank.body.data.attendance_rules, null)

    await pool.query('UPDATE provider_services SET is_active = false WHERE id = $1', [tosaId])
    const hidden = await request(`/providers/${banhoId}/profile`, 'GET', undefined, tutor)
    assert.equal(hidden.body.data.services.find(service => service.name === fixture.services.tosa.name), undefined)
    const inactiveEntry = await request(`/providers/${tosaId}/profile`, 'GET', undefined, tutor)
    assert.equal(inactiveEntry.status, 404)
    const owner = await request(`/providers/${tosaId}/profile`, 'GET', undefined, groomer)
    assert.equal(owner.status, 200)
    assert.equal(owner.body.data.services.find(service => service.name === fixture.services.tosa.name), undefined)

    const menu = await request('/providers/menu', 'GET', undefined, groomer)
    assert.equal(menu.status, 200)
    const groomerType = menu.body.data.types.find(type => type.id === fixture.typeId)
    const category = menu.body.data.categories.find(item => item.id === fixture.categoryId)
    assert.ok(groomerType)
    assert.ok(category)
    const saved = await request('/providers/menu', 'PUT', {
        offers: [{
            custom_name: customName,
            category_id: category.id,
            professional_type_id: groomerType.id,
            description: 'Hidratação demonstrativa do perfil',
            is_active: true,
            species: ['dog'],
            prices: { small: 30, medium: 45, large: 70 },
            durations_minutes: { small: 20, medium: 30, large: 40 },
        }],
    }, groomer)
    assert.equal(saved.status, 200, JSON.stringify(saved.body))
    const created = await pool.query(
        'SELECT id, price FROM provider_services WHERE provider_id = $1 AND custom_name = $2',
        [providerId, customName],
    )
    assert.equal(created.rowCount, 1)
    const customId = created.rows[0].id
    assert.equal(Number(created.rows[0].price), 30)

    const withCustom = await request(`/providers/${banhoId}/profile`, 'GET', undefined, tutor)
    const custom = withCustom.body.data.services.find(service => service.name === customName)
    assert.ok(custom)
    assert.equal(custom.id, customId)
    assert.equal(custom.price, 30)

    const detail = await request(`/providers/${customId}`, 'GET', undefined, tutor)
    assert.equal(detail.status, 200)
    assert.equal(detail.body.data.service_name, customName)
    assert.equal(detail.body.data.provider_name, fixture.name)
})

test('public profile shows the travel fee mode and value (plano 059, AC-02)', async () => {
    const setFee = (mode, fixed, perKm) => pool.query(
        'UPDATE providers SET travel_fee_mode = $2, travel_fee_fixed = $3, travel_fee_per_km = $4 WHERE id = $1',
        [providerId, mode, fixed, perKm],
    )
    const read = async () => (await request(`/providers/${banhoId}/profile`, 'GET', undefined, tutor)).body.data.travel_fee

    await setFee('included', null, null)
    assert.deepEqual(await read(), { mode: 'included', amount: 0 })
    await setFee('fixed', 15, null)
    assert.deepEqual(await read(), { mode: 'fixed', amount: 15 })
    await setFee('per_km', null, 2.5)
    assert.deepEqual(await read(), { mode: 'per_km', amount: 2.5 })
    await setFee(null, null, null)
    assert.equal(await read(), null)
})
