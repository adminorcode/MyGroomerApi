// Plano 054: migração 025 (antes e depois) e contrato de saúde e cuidados do pet.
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
const target = '025_pet_care_items.sql'
const scratchName = `mygroomer_m054_${randomBytes(4).toString('hex')}`
const tinyPhoto = { name: 'pet.png', mime_type: 'image/png', size: 70, base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }

const ids = {
    tutor: randomUUID(), outsider: randomUUID(), professional: randomUUID(), other: randomUUID(),
    provider: randomUUID(), otherProvider: randomUUID(), category: randomUUID(), service: randomUUID(),
    offer: randomUUID(), full: randomUUID(), partial: randomUUID(), empty: randomUUID(), blanks: randomUUID(),
    booking: randomUUID(), bareBooking: randomUUID(),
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

const petBody = (extra = {}) => ({
    name: 'Thor', species: 'dog', breed: 'SRD', size: 'medium', age_years: 4, weight_kg: 12.5,
    photo: tinyPhoto, vaccination_status: 'up_to_date', ...extra,
})

// O dump inicial zera o search_path da sessão; a conexão volta ao pool já restaurada.
const applyMigration = async name => {
    const client = await pool.connect()
    try {
        await client.query(readFileSync(path.join(migrationsDir, name), 'utf8'))
    } finally {
        await client.query('RESET search_path').catch(() => {})
        client.release()
    }
}

const careOf = async petId => (await pool.query(
    'SELECT kind, detail FROM pet_care_items WHERE pet_id = $1 ORDER BY kind', [petId],
)).rows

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
    for (const name of files.filter(file => file < target)) await applyMigration(name)

    await pool.query(
        `INSERT INTO users(id, name, email, password, role, email_verified_at) VALUES
         ($1,'Tutora','tutor-${ids.tutor}@mygroomer.test','x','customer',NOW()),
         ($2,'Outro tutor','outsider-${ids.outsider}@mygroomer.test','x','customer',NOW()),
         ($3,'Groomer da casa','pro-${ids.professional}@mygroomer.test','x','provider',NOW()),
         ($4,'Groomer vizinho','other-${ids.other}@mygroomer.test','x','provider',NOW())`,
        [ids.tutor, ids.outsider, ids.professional, ids.other],
    )
    await pool.query(
        'INSERT INTO providers(id, user_id, travel_gap_minutes, manual_fit) VALUES ($1,$2,30,false), ($3,$4,30,false)',
        [ids.provider, ids.professional, ids.otherProvider, ids.other],
    )
    await pool.query("INSERT INTO categories(id, name) VALUES ($1, 'Banho e tosa')", [ids.category])
    await pool.query("INSERT INTO services(id, name, category_id) VALUES ($1, 'Banho', $2)", [ids.service, ids.category])
    await pool.query(
        `INSERT INTO provider_services(id, provider_id, service_id, price, is_active, price_small, price_medium, price_large,
            duration_small_minutes, duration_medium_minutes, duration_large_minutes)
         VALUES ($1,$2,$3,100,true,100,120,140,30,60,90)`,
        [ids.offer, ids.provider, ids.service],
    )
    // Pets no formato antigo (020 e 005), antes da 025.
    await pool.query(
        `INSERT INTO pets(id, owner_id, name, species, breed, size, age_years, weight_kg,
            notes, allergies, medications, health_conditions, vaccination_up_to_date, behavior, special_care) VALUES
         ($1,$5,'Mel','cat','SRD','small',12,4.2,' Prefere colo ',' Frango ','Apoquel 1x ao dia','Sopro cardíaco',true,'Arisca no começo','Artrose'),
         ($2,$5,'Bidu','dog','Poodle','medium',5,8,'Tosa na tesoura',NULL,NULL,'   ',false,'  Late para o secador  ',NULL),
         ($3,$5,'Nina','dog','SRD','large',2,25,NULL,NULL,NULL,NULL,NULL,NULL,NULL),
         ($4,$5,'Zeca','dog','SRD','small',7,6,'   ','  ',NULL,'Otite',NULL,NULL,'')`,
        [ids.full, ids.partial, ids.empty, ids.blanks, ids.tutor],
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

test('AC-01 migration 025 moves the legacy texts into items without losing text', async () => {
    const legacy = (await pool.query(
        `SELECT id, notes, allergies, medications, health_conditions, vaccination_up_to_date, behavior, special_care
         FROM pets ORDER BY name`,
    )).rows
    assert.equal(legacy.length, 4)

    await applyMigration(target)

    const columns = (await pool.query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'pets'",
    )).rows.map(row => row.column_name)
    for (const removed of ['notes', 'allergies', 'medications', 'health_conditions', 'vaccination_up_to_date', 'behavior', 'special_care']) {
        assert.equal(columns.includes(removed), false, removed)
    }
    assert.ok(columns.includes('vaccination_status'))
    assert.ok(columns.includes('care_nothing_to_report'))

    const pets = Object.fromEntries((await pool.query(
        'SELECT id, vaccination_status, care_nothing_to_report FROM pets',
    )).rows.map(row => [row.id, row]))
    assert.equal(pets[ids.full].vaccination_status, 'up_to_date')
    assert.equal(pets[ids.partial].vaccination_status, 'not_up_to_date')
    assert.equal(pets[ids.empty].vaccination_status, null)
    assert.equal(pets[ids.blanks].vaccination_status, null)
    for (const pet of Object.values(pets)) assert.equal(pet.care_nothing_to_report, false)

    assert.deepEqual(await careOf(ids.full), [
        { kind: 'allergy', detail: 'Frango' },
        { kind: 'medication', detail: 'Apoquel 1x ao dia' },
        { kind: 'other', detail: 'Comportamento: Arisca no começo\nCondições de saúde: Sopro cardíaco\nObservações: Prefere colo' },
        { kind: 'senior_special_care', detail: 'Artrose' },
    ])
    assert.deepEqual(await careOf(ids.partial), [
        { kind: 'other', detail: 'Comportamento: Late para o secador\nObservações: Tosa na tesoura' },
    ])
    assert.deepEqual(await careOf(ids.empty), [])
    assert.deepEqual(await careOf(ids.blanks), [
        { kind: 'other', detail: 'Condições de saúde: Otite' },
    ])

    // Nenhum texto não vazio se perdeu: cada valor antigo aparado está num item.
    const migrated = (await pool.query('SELECT pet_id, detail FROM pet_care_items')).rows
    for (const row of legacy) {
        const details = migrated.filter(item => item.pet_id === row.id).map(item => item.detail).join('\n')
        for (const key of ['notes', 'allergies', 'medications', 'health_conditions', 'behavior', 'special_care']) {
            const value = row[key]?.trim()
            if (value) assert.ok(details.includes(value), `${row.id}.${key}`)
        }
    }

    await assert.rejects(pool.query("UPDATE pets SET vaccination_status = 'maybe' WHERE id = $1", [ids.empty]))
    await assert.rejects(pool.query("INSERT INTO pet_care_items(pet_id, kind) VALUES ($1, 'allergy')", [ids.full]))
    await assert.rejects(pool.query("INSERT INTO pet_care_items(pet_id, kind) VALUES ($1, 'bath_fear')", [ids.empty]))
})

test('pet contract and the professional sheet read the new care format', async () => {
    // A API em processo usa o esquema atual: aplica as migrations posteriores à 025
    // (ex.: 032, situação da conta lida pelo middleware de autenticação do 065).
    const later = readdirSync(migrationsDir).filter(name => /^\d+.*\.sql$/.test(name) && name > target).sort()
    for (const name of later) await applyMigration(name)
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
    tokens.outsider = generateJwtToken({ id: ids.outsider, role: 'customer' })
    tokens.professional = generateJwtToken({ id: ids.professional, role: 'provider' })
    tokens.other = generateJwtToken({ id: ids.other, role: 'provider' })

    // AC-02: vacinação obrigatória no POST e no PATCH.
    const { vaccination_status: _omitted, ...withoutVaccination } = petBody()
    const missing = await request('/pets', 'POST', withoutVaccination, tokens.tutor)
    assert.equal(missing.status, 400)
    assert.deepEqual(missing.body.errors, [{ field: 'vaccination_status', message: 'Informe a vacinação' }])
    const patchMissing = await request(`/pets/${ids.full}`, 'PATCH', withoutVaccination, tokens.tutor)
    assert.equal(patchMissing.status, 400)
    assert.deepEqual(patchMissing.body.errors, [{ field: 'vaccination_status', message: 'Informe a vacinação' }])

    // AC-03: regras de care.
    const conflict = await request('/pets', 'POST', petBody({ care: { nothing_to_report: true, items: [{ kind: 'dryer_stress' }] } }), tokens.tutor)
    assert.equal(conflict.status, 400)
    assert.equal(conflict.body.errors[0].field, 'care.nothing_to_report')
    const repeated = await request('/pets', 'POST', petBody({ care: { items: [{ kind: 'other', detail: 'a' }, { kind: 'other', detail: 'b' }] } }), tokens.tutor)
    assert.equal(repeated.status, 400)
    const tooLong = await request('/pets', 'POST', petBody({ care: { items: [{ kind: 'other', detail: 'a'.repeat(501) }] } }), tokens.tutor)
    assert.equal(tooLong.status, 400)
    assert.equal(tooLong.body.errors[0].field, 'care.items.0.detail')

    const bare = await request('/pets', 'POST', petBody({ name: 'Sem cuidados', vaccination_status: 'unknown' }), tokens.tutor)
    assert.equal(bare.status, 201, JSON.stringify(bare.body))
    assert.equal(bare.body.data.vaccination_status, 'unknown')
    assert.deepEqual(bare.body.data.care, { nothing_to_report: false, items: [] })
    for (const legacy of ['notes', 'allergies', 'vaccination_up_to_date']) assert.equal(legacy in bare.body.data, false, legacy)

    const created = await request('/pets', 'POST', petBody({ care: { nothing_to_report: false, items: [
        { kind: 'other', detail: '  Gosta de petisco  ' },
        { kind: 'dryer_stress', detail: '   ' },
        { kind: 'allergy', detail: 'Shampoo com perfume' },
    ] } }), tokens.tutor)
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const petId = created.body.data.id
    const expectedItems = [
        { kind: 'allergy', detail: 'Shampoo com perfume' },
        { kind: 'dryer_stress', detail: null },
        { kind: 'other', detail: 'Gosta de petisco' },
    ]
    assert.deepEqual(created.body.data.care, { nothing_to_report: false, items: expectedItems })

    const read = await request(`/pets/${petId}`, 'GET', undefined, tokens.tutor)
    assert.deepEqual(read.body.data.care.items, expectedItems)
    assert.equal(read.body.data.vaccination_status, 'up_to_date')
    const list = await request('/pets', 'GET', undefined, tokens.tutor)
    const migratedPet = list.body.data.find(pet => pet.id === ids.full)
    assert.equal(migratedPet.vaccination_status, 'up_to_date')
    assert.deepEqual(migratedPet.care.items.map(item => item.kind), ['allergy', 'medication', 'senior_special_care', 'other'])
    assert.equal(list.body.data.find(pet => pet.id === ids.empty).vaccination_status, null)
    assert.deepEqual(list.body.data.find(pet => pet.id === ids.empty).care, { nothing_to_report: false, items: [] })

    // Só o dono lê e edita.
    assert.equal((await request(`/pets/${petId}`, 'GET', undefined, tokens.outsider)).status, 404)
    assert.equal((await request(`/pets/${petId}`, 'PATCH', petBody(), tokens.outsider)).status, 404)
    assert.equal((await request('/pets', 'GET', undefined, tokens.professional)).status, 403)

    // PATCH grava o formulário inteiro: care presente substitui tudo; ausente grava sem itens (AC-03 do README).
    const kept = await request(`/pets/${petId}`, 'PATCH', petBody({ name: 'Thor II', vaccination_status: 'not_up_to_date', care: { items: expectedItems } }), tokens.tutor)
    assert.equal(kept.status, 200, JSON.stringify(kept.body))
    assert.equal(kept.body.data.name, 'Thor II')
    assert.equal(kept.body.data.vaccination_status, 'not_up_to_date')
    assert.deepEqual(kept.body.data.care.items, expectedItems)
    const nothing = await request(`/pets/${petId}`, 'PATCH', petBody({ care: { nothing_to_report: true, items: [] } }), tokens.tutor)
    assert.equal(nothing.status, 200)
    assert.deepEqual(nothing.body.data.care, { nothing_to_report: true, items: [] })
    assert.deepEqual(await careOf(petId), [])
    const replaced = await request(`/pets/${petId}`, 'PATCH', petBody({ care: { items: [{ kind: 'medication', detail: 'Vermífugo' }] } }), tokens.tutor)
    assert.deepEqual(replaced.body.data.care, { nothing_to_report: false, items: [{ kind: 'medication', detail: 'Vermífugo' }] })
    const failed = await request(`/pets/${petId}`, 'PATCH', petBody({ care: { items: [{ kind: 'allergy' }] } }), tokens.tutor)
    assert.equal(failed.status, 400)
    assert.deepEqual(await careOf(petId), [{ kind: 'medication', detail: 'Vermífugo' }])
    const withoutCare = await request(`/pets/${petId}`, 'PATCH', petBody(), tokens.tutor)
    assert.equal(withoutCare.status, 200)
    assert.deepEqual(withoutCare.body.data.care, { nothing_to_report: false, items: [] })
    assert.deepEqual(await careOf(petId), [])

    // Edição de pet migrado: o other migrado aceita ser regravado se couber em 500.
    const migratedEdit = await request(`/pets/${ids.full}`, 'PATCH', petBody({
        name: 'Mel', species: 'cat', size: 'small', vaccination_status: 'up_to_date',
        care: { items: migratedPet.care.items },
    }), tokens.tutor)
    assert.equal(migratedEdit.status, 200, JSON.stringify(migratedEdit.body))
    assert.deepEqual(migratedEdit.body.data.care.items, migratedPet.care.items)

    // AC-04: ficha do profissional.
    await pool.query(
        `INSERT INTO bookings(id, customer_id, pet_id, provider_service_id, scheduled_at, customer_location, booking_status, duration_minutes, service_price)
         VALUES ($1,$2,$3,$4,NOW() + INTERVAL '2 days','Rua das Flores, 123','confirmed',60,100),
                ($5,$2,NULL,$4,NOW() + INTERVAL '3 days','Rua das Flores, 123','confirmed',60,100)`,
        [ids.booking, ids.tutor, ids.partial, ids.offer, ids.bareBooking],
    )
    const sheet = await request(`/providers/requests/${ids.booking}/profile`, 'GET', undefined, tokens.professional)
    assert.equal(sheet.status, 200, JSON.stringify(sheet.body))
    assert.deepEqual(sheet.body.data.anamnesis, {
        vaccination_status: 'not_up_to_date',
        nothing_to_report: false,
        items: [{ kind: 'other', detail: 'Comportamento: Late para o secador\nObservações: Tosa na tesoura' }],
    })
    assert.equal('notes' in sheet.body.data.pet, false)
    assert.equal((await request(`/providers/requests/${ids.booking}/profile`, 'GET', undefined, tokens.other)).status, 403)
    const noPet = await request(`/providers/requests/${ids.bareBooking}/profile`, 'GET', undefined, tokens.professional)
    assert.equal(noPet.status, 200)
    assert.equal(noPet.body.data.anamnesis, null)

    // O detalhe do agendamento mantém pet_notes, agora lido do item "other".
    const detail = await request(`/bookings/${ids.booking}`, 'GET', undefined, tokens.tutor)
    assert.equal(detail.status, 200, JSON.stringify(detail.body))
    assert.equal(detail.body.data.pet_notes, 'Comportamento: Late para o secador\nObservações: Tosa na tesoura')
})
