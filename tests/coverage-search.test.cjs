require('dotenv').config({ quiet: true })
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { Pool } = require('pg')
const { createIsolatedProvider } = require('./helpers/isolated-provider.cjs')

const base = 'http://127.0.0.1:3000/api/v1'
const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const password = 'admin'
const createdUsers = []
const farName = 'Groomer Distante'
let tutor
// Profissional próprio deste arquivo: o groomer de demonstração muda pelo uso do app.
let fixture

const request = async (route, token) => {
    const response = await fetch(base + route, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: AbortSignal.timeout(20000),
    })
    return { status: response.status, body: await response.json() }
}

before(async () => {
    assert.equal(process.env.LOCAL_TEST_MODE, 'true', 'Test requires the explicitly configured local environment')
    const url = new URL(process.env.DATABASE_URL)
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.pathname === '/mygroomer_dev', 'Refusing nonlocal database')
    fixture = await createIsolatedProvider(pool, { label: 'Cobertura' })
    const login = await fetch(base + '/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'tutor@email.com', password }),
        signal: AbortSignal.timeout(10000),
    })
    const session = await login.json()
    assert.equal(login.status, 200)
    tutor = session.token

    const farUser = crypto.randomUUID()
    const farProvider = crypto.randomUUID()
    const farOffer = crypto.randomUUID()
    createdUsers.push(farUser)
    await pool.query(
        `INSERT INTO users(id, name, email, role, email_verified_at)
         VALUES ($1, $2, $3, 'provider', NOW())`,
        [farUser, farName, `far-${farUser}@mygroomer.test`]
    )
    await pool.query(
        `INSERT INTO providers(id, user_id, is_verified, payout_method, base_address, base_latitude, base_longitude, radius_km)
         VALUES ($1, $2, true, 'mobile_money', 'Copacabana, Rio de Janeiro', -22.971177, -43.182543, 8)`,
        [farProvider, farUser]
    )
    await pool.query(
        `INSERT INTO provider_services(id, provider_id, service_id, price) VALUES ($1, $2, $3, 999)`,
        [farOffer, farProvider, fixture.services.banho.id]
    )
})

after(async () => {
    if (createdUsers.length) {
        await pool.query(
            'DELETE FROM provider_services WHERE provider_id IN (SELECT id FROM providers WHERE user_id = ANY($1::uuid[]))',
            [createdUsers],
        )
        await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUsers])
    }
    if (fixture) await fixture.cleanup()
    await pool.end()
})

const coverage = (address, extra = '') =>
    request(`/providers/coverage?address=${encodeURIComponent(address)}${extra}`, tutor)

test('address inside the groomer radius lists that groomer and the published price', async () => {
    const banho = await coverage('Avenida Paulista, São Paulo', `&service_id=${fixture.services.banho.id}`)
    assert.equal(banho.status, 200)
    const names = banho.body.data.providers.map(item => item.name)
    assert.ok(names.includes(fixture.name))
    assert.equal(names.includes(farName), false)
    const offer = banho.body.data.providers.find(item => item.name === fixture.name)
    assert.equal(offer.provider_id, fixture.providerId)
    assert.equal(Number(offer.price), fixture.services.banho.price)
    assert.equal(offer.service_name, fixture.services.banho.name)
    assert.equal(Number(offer.average_rating), 5)

    const tosa = await coverage('Avenida Paulista, São Paulo', `&service_id=${fixture.services.tosa.id}`)
    assert.equal(tosa.status, 200)
    const tosaOffer = tosa.body.data.providers.find(item => item.name === fixture.name)
    assert.equal(tosaOffer.service_name, fixture.services.tosa.name)
    assert.equal(Number(tosaOffer.price), fixture.services.tosa.price)

    const modality = await coverage('Avenida Paulista, São Paulo', `&category_id=${fixture.categoryId}`)
    assert.equal(modality.status, 200)
    const cheapest = modality.body.data.providers.filter(item => item.name === fixture.name)
    assert.equal(cheapest.length, 1)
    assert.equal(Number(cheapest[0].price), fixture.services.banho.price)
})

test('address outside the groomer radius omits that groomer', async () => {
    const away = await coverage('Jabaquara, São Paulo', `&service_id=${fixture.services.banho.id}`)
    assert.equal(away.status, 200)
    assert.deepEqual(away.body.data.providers.map(item => item.name), [])

    const rio = await coverage('Copacabana, Rio de Janeiro', `&service_id=${fixture.services.banho.id}`)
    assert.equal(rio.status, 200)
    const names = rio.body.data.providers.map(item => item.name)
    assert.ok(names.includes(farName))
    assert.equal(names.includes(fixture.name), false)
})

test('coverage search lists everyone in the radius from the address alone', async () => {
    // Endereço sozinho é intencional (coverageSearchSchema): lista quem atende no raio.
    const addressOnly = await coverage('Avenida Paulista, São Paulo')
    assert.equal(addressOnly.status, 200)
    const names = addressOnly.body.data.providers.map(item => item.name)
    assert.ok(names.includes(fixture.name))
    assert.equal(names.includes(farName), false)
})

test('coverage search rejects a latitude without longitude and an unknown address', async () => {
    const halfPoint = await coverage('Avenida Paulista, São Paulo', `&latitude=${fixture.base.latitude}`)
    assert.equal(halfPoint.status, 400)
    assert.ok(halfPoint.body.errors.some(error => error.field === 'latitude' && error.message === 'Informe latitude e longitude juntas'))
    const unknown = await coverage('Rua sem mapa, 10', `&service_id=${fixture.services.banho.id}`)
    assert.equal(unknown.status, 400)
    assert.equal(unknown.body.message, 'Não foi possível localizar este endereço.')
    const pinheiros = await coverage('Rua dos Pinheiros, 500, São Paulo', `&service_id=${fixture.services.banho.id}`)
    assert.equal(pinheiros.status, 200)
    assert.equal(pinheiros.body.data.providers.some(item => item.name === farName), false)
})
