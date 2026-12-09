// Cadastro profissional (plano G02) e ticket 062 do épico 060: foto do RG/CNH como anexo do cadastro
// (D11), "Certificações ou formação" opcional (D13) e envio à validação sem mínimo de fotos (D12).
// Roda num banco descartável criado no PostgreSQL local, com a API montada em processo numa porta
// efêmera. Não toca em mygroomer_dev nem na API do usuário em :3000.
require('dotenv').config({ quiet: true })
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { readdirSync, readFileSync } = require('node:fs')
const path = require('node:path')
const { Pool } = require('pg')

const migrationsDir = path.resolve(__dirname, '../migrations')
const identityTarget = '030_provider_identity_document.sql'
const scratchName = `mygroomer_r062_${crypto.randomBytes(4).toString('hex')}`
const password = 'Registration#2026'
const typeIds = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
const tutorId = crypto.randomUUID()
const evidence = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF')
const file = { name: 'certificado.pdf', mime_type: 'application/pdf', size: evidence.length, base64: evidence.toString('base64') }
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lK0AAAAASUVORK5CYII=', 'base64')
const identity = { name: 'cnh.png', mime_type: 'image/png', size: png.length, base64: png.toString('base64'), kind: 'identity_document' }
const IDENTITY_MISSING = 'Envie a foto do RG ou da CNH no cadastro antes de enviar para validação.'

let adminPool
let pool
let server
let base
let originalUrl
let tokenFor
let account
let other
let tutor

const request = async (route, method = 'GET', body, token) => {
    const response = await fetch(base + route, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
    })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : {} }
}
const details = overrides => ({
    document: '52998224725', experience: 'Experiência com atendimento domiciliar.', certifications: 'Curso de banho e tosa.',
    professional_type_ids: typeIds.slice(0, 2), attachments: [], ...overrides,
})
const signup = async (overrides = {}) => {
    const email = `registration-${crypto.randomUUID()}@mygroomer.test`
    const payload = { name: 'Maria de Teste', email, password, role: 'provider', phone_number: '+5511987654321', registration: details(), ...overrides }
    const result = await request('/auth/register', 'POST', payload)
    return { ...result, email, payload }
}
const accountOf = async created => {
    const row = (await pool.query('SELECT u.id AS user_id, p.id AS provider_id FROM users u JOIN providers p ON p.user_id = u.id WHERE u.email = $1', [created.email])).rows[0]
    return { ...created, providerId: row.provider_id, token: tokenFor(row.user_id, 'provider') }
}
const form = overrides => ({ name: 'Maria de Teste', email: account.email, phone_number: '+5511987654321', ...details(), mode: 'continue', ...overrides })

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
    assert.ok(files.includes(identityTarget))
    // Onda 2 do épico: aplica todas as migrations (o `authenticate` lê colunas de migrations posteriores).
    for (const name of files) {
        const client = await pool.connect()
        try {
            await client.query(readFileSync(path.join(migrationsDir, name), 'utf8'))
        } finally {
            await client.query('RESET search_path').catch(() => {})
            client.release()
        }
    }
    await pool.query(
        'INSERT INTO professional_types(id, name, is_active) VALUES ($1, $4, true), ($2, $5, true), ($3, $6, false)',
        [...typeIds, ...typeIds.map((id, index) => `Registration type ${index} ${id}`)],
    )
    await pool.query("INSERT INTO categories(id, name, description, is_active) VALUES ($1, 'Banho e Tosa', 'Categoria do teste', true)", [crypto.randomUUID()])
    await pool.query(
        "INSERT INTO users(id, name, email, password, role, email_verified_at) VALUES ($1, 'Tutora', $2, 'x', 'customer', NOW())",
        [tutorId, `tutor-${tutorId}@mygroomer.test`],
    )

    process.env.DATABASE_URL = url.toString()
    const db = require('../dist/config/database.config')
    await db.connectDB()
    const { createApp } = require('../dist/app')
    const { generateJwtToken } = require('../dist/shared/auth/jwt')
    tokenFor = (id, role) => generateJwtToken({ id, role })
    server = await new Promise(resolve => {
        const listening = createApp().listen(0, '127.0.0.1', () => resolve(listening))
    })
    base = `http://127.0.0.1:${server.address().port}/api/v1`

    const created = await signup({ registration: details({ attachments: [file] }) })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    account = await accountOf(created)
    const second = await signup()
    assert.equal(second.status, 201, JSON.stringify(second.body))
    other = await accountOf(second)
    tutor = tokenFor(tutorId, 'customer')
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

test('public catalog contains only active id/name, authenticated catalog remains protected', async () => {
    const result = await request('/professional-types/public?include_inactive=true')
    assert.equal(result.status, 200)
    assert.ok(typeIds.slice(0, 2).every(id => result.body.data.some(type => type.id === id)))
    assert.ok(!result.body.data.some(type => type.id === typeIds[2]))
    assert.ok(result.body.data.every(type => Object.keys(type).sort().join(',') === 'id,name'))
    assert.equal((await request('/professional-types')).status, 401)
})

test('only authenticated professionals read/write their own registration', async () => {
    assert.equal((await request('/providers/registration')).status, 401)
    assert.equal((await request('/providers/registration', 'GET', undefined, tutor)).status, 403)
    assert.equal((await request('/providers/registration', 'PUT', form(), tutor)).status, 403)
    const result = await request('/providers/registration', 'GET', undefined, account.token)
    assert.equal(result.status, 200)
    assert.equal(result.body.data.email, account.email)
    assert.equal(result.body.data.status, 'completed')
    assert.deepEqual(result.body.data.professional_type_ids.sort(), typeIds.slice(0, 2).sort())
    assert.equal(result.body.data.attachments.length, 1)
    // 062: anexo enviado sem `kind` é evidência.
    assert.equal(result.body.data.attachments[0].kind, 'evidence')
    assert.equal(result.body.data.attachments[0].base64, undefined)
    assert.equal(result.body.data.attachments[0].content, undefined)
    const stored = await pool.query('SELECT is_verified, payout_method FROM providers WHERE id = $1', [account.providerId])
    assert.equal(stored.rows[0].is_verified, false)
    assert.equal(stored.rows[0].payout_method, null)
})

test('blank drafts and multiple types survive save/read, completion updates linked types', async () => {
    const initial = (await request('/providers/registration', 'GET', undefined, account.token)).body.data
    const blank = form({ name: '', document: '', phone_number: '', experience: '', certifications: '', professional_type_ids: [], attachments: initial.attachments, mode: 'draft' })
    const saved = await request('/providers/registration', 'PUT', blank, account.token)
    assert.equal(saved.status, 200, JSON.stringify(saved.body))
    assert.equal(saved.body.data.status, 'draft')
    assert.equal(saved.body.data.name, '')
    assert.deepEqual(saved.body.data.professional_type_ids, [])
    const reread = await request('/providers/registration', 'GET', undefined, account.token)
    assert.deepEqual(reread.body.data, saved.body.data)
    assert.equal((await request('/providers/registration', 'PUT', { ...blank, mode: 'continue' }, account.token)).status, 400)
    const completed = await request('/providers/registration', 'PUT', form({ attachments: initial.attachments }), account.token)
    assert.equal(completed.status, 200, JSON.stringify(completed.body))
    assert.equal(completed.body.data.status, 'completed')
    const links = await pool.query('SELECT professional_type_id FROM provider_professional_types WHERE provider_id = $1', [account.providerId])
    assert.deepEqual(links.rows.map(row => row.professional_type_id).sort(), typeIds.slice(0, 2).sort())
})

test('062 AC-02: certifications are optional at signup and on the authenticated form (D13)', async () => {
    const created = await signup({ registration: details({ certifications: '' }) })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const optional = await accountOf(created)
    const read = await request('/providers/registration', 'GET', undefined, optional.token)
    assert.equal(read.body.data.status, 'completed')
    assert.equal(read.body.data.certifications, '')
    const saved = await request('/providers/registration', 'PUT', {
        name: 'Maria de Teste', email: optional.email, phone_number: '+5511987654321', ...details({ certifications: '   ' }), mode: 'continue',
    }, optional.token)
    assert.equal(saved.status, 200, JSON.stringify(saved.body))
    assert.equal(saved.body.data.certifications, '')
    // O limite de 500 caracteres continua.
    assert.equal((await request('/providers/registration', 'PUT', {
        name: 'Maria de Teste', email: optional.email, phone_number: '+5511987654321', ...details({ certifications: 'a'.repeat(501) }), mode: 'continue',
    }, optional.token)).status, 400)
})

test('062 AC-01: the ID photo is a registration attachment, required to submit for validation (D11, D12)', async () => {
    const created = await signup()
    assert.equal(created.status, 201)
    const pro = await accountOf(created)
    const body = overrides => ({ name: 'Maria de Teste', email: pro.email, phone_number: '+5511987654321', ...details(overrides), mode: 'continue' })

    // Cadastro concluído sem a foto: o envio não avança e diz o que falta. Nenhum pedido é criado.
    const blocked = await request('/providers/me/verification-request', 'POST', undefined, pro.token)
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.message, IDENTITY_MISSING)
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM provider_verification_requests WHERE provider_id = $1', [pro.providerId])).rows[0].n, 0)

    // Só JPG/PNG e uma foto; evidências continuam limitadas a 5, sem contar a foto do documento.
    const pdfIdentity = { ...file, name: 'rg.pdf', kind: 'identity_document' }
    assert.equal((await request('/providers/registration', 'PUT', body({ attachments: [pdfIdentity] }), pro.token)).status, 400)
    assert.equal((await request('/providers/registration', 'PUT', body({ attachments: [identity, { ...identity, name: 'rg.png' }] }), pro.token)).status, 400)
    const evidences = Array.from({ length: 5 }, (_, index) => ({ ...file, name: `certificado-${index}.pdf` }))
    assert.equal((await request('/providers/registration', 'PUT', body({ attachments: [...evidences, { ...file, name: 'sexto.pdf' }] }), pro.token)).status, 400)
    const full = await request('/providers/registration', 'PUT', body({ attachments: [...evidences, identity] }), pro.token)
    assert.equal(full.status, 200, JSON.stringify(full.body))
    assert.equal(full.body.data.attachments.filter(item => item.kind === 'evidence').length, 5)
    const savedIdentity = full.body.data.attachments.find(item => item.kind === 'identity_document')
    assert.equal(savedIdentity.name, 'cnh.png')
    const stored = await pool.query("SELECT kind, octet_length(content) AS bytes FROM provider_registration_attachments WHERE provider_id = $1 AND kind = 'identity_document'", [pro.providerId])
    assert.equal(stored.rows.length, 1)
    assert.equal(stored.rows[0].bytes, png.length)
    // O banco também recusa um segundo documento (índice único parcial) e documento em PDF.
    await assert.rejects(pool.query(
        "INSERT INTO provider_registration_attachments(provider_id, name, mime_type, size, content, kind) VALUES ($1, 'b.png', 'image/png', $2, $3, 'identity_document')",
        [pro.providerId, png.length, png],
    ))
    await assert.rejects(pool.query(
        "UPDATE provider_registration_attachments SET mime_type = 'application/pdf' WHERE provider_id = $1 AND kind = 'identity_document'",
        [pro.providerId],
    ))

    // Sem nenhuma foto na galeria (D12), com a foto do documento: o envio é aceito.
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM provider_gallery_photos WHERE provider_id = $1', [pro.providerId])).rows[0].n, 0)
    const sent = await request('/providers/me/verification-request', 'POST', undefined, pro.token)
    assert.equal(sent.status, 201, JSON.stringify(sent.body))
    assert.equal(sent.body.data.status, 'pending')

    // Trocar a foto (tirar a salva e mandar outra) mantém uma só.
    const replaced = await request('/providers/registration', 'PUT', body({ attachments: [{ ...identity, name: 'rg-novo.png' }] }), pro.token)
    assert.equal(replaced.status, 200, JSON.stringify(replaced.body))
    assert.deepEqual(replaced.body.data.attachments.map(item => [item.name, item.kind]), [['rg-novo.png', 'identity_document']])
    assert.notEqual(replaced.body.data.attachments[0].id, savedIdentity.id)

    // A foto também vai no cadastro público (signup).
    const withPhoto = await signup({ registration: details({ attachments: [identity] }) })
    assert.equal(withPhoto.status, 201, JSON.stringify(withPhoto.body))
    const signed = await accountOf(withPhoto)
    assert.equal((await request('/providers/me/verification-request', 'POST', undefined, signed.token)).status, 201)
})

test('missing fields and invalid types do not create an account or partially update an existing one', async () => {
    for (const overrides of [
        { registration: undefined },
        { registration: details({ professional_type_ids: [] }) },
        { registration: details({ professional_type_ids: [typeIds[2]] }) },
        { registration: details({ professional_type_ids: [crypto.randomUUID()] }) },
        { registration: details({ experience: 'a'.repeat(501) }) },
        { registration: details({ document: '12345678900' }) },
        { registration: details({ attachments: [{ ...file, kind: 'identity_document' }] }) },
    ]) {
        const result = await signup(overrides)
        assert.equal(result.status, 400, JSON.stringify(result.body))
        assert.equal((await pool.query('SELECT id FROM users WHERE email = $1', [result.email])).rowCount, 0)
    }
    const initial = (await request('/providers/registration', 'GET', undefined, account.token)).body.data
    const rejected = await request('/providers/registration', 'PUT', form({ name: 'Alteração recusada', professional_type_ids: [typeIds[2]] }), account.token)
    assert.equal(rejected.status, 400)
    assert.deepEqual((await request('/providers/registration', 'GET', undefined, account.token)).body.data, initial)
    assert.equal((await request('/providers/registration', 'PUT', form({ email: other.email }), account.token)).status, 400)
})

test('files validate actual content and cannot reference another professional evidence', async () => {
    const current = (await request('/providers/registration', 'GET', undefined, account.token)).body.data
    const stolen = await request('/providers/registration', 'PUT', { ...form({ email: other.email }), attachments: current.attachments }, other.token)
    assert.equal(stolen.status, 400)
    const invalid = { ...file, base64: Buffer.from('not PDF!').toString('base64'), size: 8 }
    assert.equal((await request('/providers/registration', 'PUT', form({ attachments: [invalid] }), account.token)).status, 400)
    assert.equal((await request('/providers/registration', 'PUT', form({ attachments: [{ ...file, mime_type: 'text/plain' }] }), account.token)).status, 400)
    assert.equal((await request('/providers/registration', 'PUT', form({ attachments: [{ ...file, size: 10485761 }] }), account.token)).status, 400)
    const exact = Buffer.alloc(10485760); exact.write('%PDF-1.4')
    const accepted = await request('/providers/registration', 'PUT', form({ attachments: [{ name: 'limite.pdf', mime_type: 'application/pdf', size: exact.length, base64: exact.toString('base64') }] }), account.token)
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body))
    const stored = await pool.query('SELECT octet_length(content) AS bytes FROM provider_registration_attachments WHERE provider_id = $1', [account.providerId])
    assert.equal(stored.rows[0].bytes, 10485760)
    const removed = await request('/providers/registration', 'PUT', form(), account.token)
    assert.equal(removed.status, 200)
    assert.equal((await pool.query('SELECT id FROM provider_registration_attachments WHERE provider_id = $1', [account.providerId])).rowCount, 0)
})

test('types used in active services cannot be removed and verified state is never granted or erased here', async () => {
    const category = (await pool.query('SELECT id FROM categories LIMIT 1')).rows[0].id
    await pool.query(
        'INSERT INTO provider_services(provider_id, custom_name, category_id, professional_type_id, is_active, price) VALUES ($1, $2, $3, $4, true, 50)',
        [account.providerId, `Registration service ${crypto.randomUUID()}`, category, typeIds[1]],
    )
    const rejected = await request('/providers/registration', 'PUT', form({ professional_type_ids: [typeIds[0]] }), account.token)
    assert.equal(rejected.status, 409)
    await pool.query('UPDATE providers SET is_verified = true WHERE id = $1', [account.providerId])
    assert.equal((await request('/providers/registration', 'PUT', form(), account.token)).status, 200)
    assert.equal((await pool.query('SELECT is_verified FROM providers WHERE id = $1', [account.providerId])).rows[0].is_verified, true)
})
