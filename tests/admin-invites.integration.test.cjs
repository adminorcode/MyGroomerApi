// Ticket 070 (épico 060): convite de admin por e-mail.
// Banco descartável no PostgreSQL local com TODAS as migrations e API em processo numa porta efêmera.
// Não toca em mygroomer_dev nem na API do usuário em :3000.
require('dotenv').config({ quiet: true })
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID, randomBytes, createHash } = require('node:crypto')
const { readdirSync, readFileSync } = require('node:fs')
const { Writable } = require('node:stream')
const path = require('node:path')
const { Pool } = require('pg')

const migrationsDir = path.resolve(__dirname, '../migrations')
const target = '034_admin_invites.sql'
const scratchName = `mygroomer_m070_${randomBytes(4).toString('hex')}`

const ids = { admin: randomUUID(), tutor: randomUUID(), professional: randomUUID(), provider: randomUUID() }
const emails = {
    admin: `admin-${ids.admin}@mygroomer.test`,
    tutor: `tutor-${ids.tutor}@mygroomer.test`,
    professional: `pro-${ids.professional}@mygroomer.test`,
}
const STRONG_PASSWORD = 'Equipe#2026'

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

const invitesOf = async email => (await pool.query('SELECT * FROM admin_invites WHERE email = $1 ORDER BY created_at, id', [email])).rows
const auditOf = async action => (await pool.query('SELECT * FROM admin_audit_log WHERE action = $1 ORDER BY created_at, id', [action])).rows
const roleOf = async email => (await pool.query('SELECT role FROM users WHERE lower(email) = lower($1)', [email])).rows.map(row => row.role)
const outbox = async (email, token = tokens.admin) => {
    const response = await request(`/admin/invites/local-outbox?email=${encodeURIComponent(email)}`, 'GET', undefined, token)
    assert.equal(response.status, 200, JSON.stringify(response.body))
    return response.body.data
}
const tokenFromLink = link => {
    const match = /\/convite\/([0-9a-f]{64})$/.exec(link)
    assert.ok(match, `link inesperado: ${link}`)
    return match[1]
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

    const files = readdirSync(migrationsDir).filter(name => /^\d+.*\.sql$/.test(name)).sort()
    assert.ok(files.includes(target))
    // A API em processo lê colunas de migrations anteriores (ex.: 032 no middleware); aplica todas.
    for (const name of files) await applyMigration(name)

    await pool.query(
        `INSERT INTO users(id, name, email, password, role, email_verified_at) VALUES
         ($1,'Equipe Fundadora',$2,'x','admin',NOW()),
         ($3,'Tutora',$4,'x','customer',NOW()),
         ($5,'Groomer',$6,'x','provider',NOW())`,
        [ids.admin, emails.admin, ids.tutor, emails.tutor, ids.professional, emails.professional],
    )
    await pool.query('INSERT INTO providers(id, user_id, travel_gap_minutes, manual_fit) VALUES ($1,$2,30,false)', [ids.provider, ids.professional])

    process.env.DATABASE_URL = url.toString()
    process.env.CLIENT_URL = 'http://localhost:8095'
    const db = require('../dist/config/database.config')
    await db.connectDB()
    const { createApp } = require('../dist/app')
    const { generateJwtToken } = require('../dist/shared/auth/jwt')
    server = await new Promise(resolve => {
        const listening = createApp().listen(0, '127.0.0.1', () => resolve(listening))
    })
    base = `http://127.0.0.1:${server.address().port}/api/v1`
    tokens.admin = generateJwtToken({ id: ids.admin, role: 'admin' })
    tokens.tutor = generateJwtToken({ id: ids.tutor, role: 'customer' })
    tokens.professional = generateJwtToken({ id: ids.professional, role: 'provider' })
})

after(async () => {
    delete process.env.FIRST_ADMIN_EMAIL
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

test('only admin reaches /admin/invites (401 without token, 403 to tutor and professional)', async () => {
    const someId = randomUUID()
    const routes = [
        ['/admin/invites', 'GET', undefined],
        ['/admin/invites', 'POST', { name: 'Ana', email: 'ana@mygroomer.test' }],
        [`/admin/invites/${someId}/resend`, 'POST', undefined],
        [`/admin/invites/${someId}/cancel`, 'POST', undefined],
        ['/admin/invites/local-outbox', 'GET', undefined],
    ]
    for (const [route, method, body] of routes) {
        assert.equal((await request(route, method, body)).status, 401, route)
        assert.equal((await request(route, method, body, tokens.tutor)).status, 403, route)
        assert.equal((await request(route, method, body, tokens.professional)).status, 403, route)
    }
    assert.deepEqual(await invitesOf('ana@mygroomer.test'), [])
})

test('invite validates name and e-mail format with the error on the field (AC-mascara)', async () => {
    for (const email of ['', 'ana', 'ana@', 'ana@mygroomer', 'ana @@x.com']) {
        const response = await request('/admin/invites', 'POST', { name: 'Ana', email }, tokens.admin)
        assert.equal(response.status, 400, email)
        assert.ok(response.body.errors.some(error => error.field === 'email' && error.message === 'Informe um e-mail válido.'), JSON.stringify(response.body))
    }
    const noName = await request('/admin/invites', 'POST', { name: '   ', email: 'ana@mygroomer.test' }, tokens.admin)
    assert.equal(noName.status, 400)
    assert.ok(noName.body.errors.some(error => error.field === 'name' && error.message === 'Informe o nome.'))
    const extra = await request('/admin/invites', 'POST', { name: 'Ana', email: 'ana@mygroomer.test', role: 'admin' }, tokens.admin)
    assert.equal(extra.status, 400)
    assert.deepEqual(await invitesOf('ana@mygroomer.test'), [])
})

test('e-mail with an account of any role is refused on the field and nobody is promoted (AC-02, D14)', async () => {
    for (const [email, role] of [[emails.tutor, 'customer'], [emails.professional, 'provider'], [emails.admin, 'admin']]) {
        // Variação de caixa e espaços também é a mesma conta.
        const response = await request('/admin/invites', 'POST', { name: 'Alguém', email: ` ${email.toUpperCase()} ` }, tokens.admin)
        assert.equal(response.status, 409, email)
        assert.equal(response.body.errors[0].field, 'email')
        assert.equal(response.body.errors[0].message, 'Este e-mail já tem uma conta no Tio de Pet. Convide outro e-mail.')
        assert.deepEqual(await roleOf(email), [role])
        assert.deepEqual(await invitesOf(email), [])
    }
})

let acceptedEmail
let acceptedToken

test('invite, resend and cancel: link stored only as hash, old link invalid, audit recorded (AC-01, AC-04, AC-05, AC-06)', async () => {
    const email = `nova-${randomBytes(3).toString('hex')}@mygroomer.test`
    const created = await request('/admin/invites', 'POST', { name: '  Nova Pessoa  ', email: ` ${email.toUpperCase()} ` }, tokens.admin)
    assert.equal(created.status, 201, JSON.stringify(created.body))
    assert.equal(created.body.notice_status, 'logged')
    assert.equal(created.body.data.email, email)
    assert.equal(created.body.data.name, 'Nova Pessoa')
    assert.equal(created.body.data.expired, false)
    assert.equal(created.body.data.invited_by_name, 'Equipe Fundadora')
    const expiresIn = new Date(created.body.data.expires_at).getTime() - Date.now()
    assert.ok(expiresIn > 6.9 * 86400000 && expiresIn <= 7 * 86400000, 'validade de 7 dias')
    assert.equal(JSON.stringify(created.body).includes('token'), false, 'a resposta não traz o token')

    const [mail] = await outbox(email)
    assert.equal(mail.subject, 'Convite para a equipe do Tio de Pet')
    assert.match(mail.link, /^http:\/\/localhost:8095\/convite\/[0-9a-f]{64}$/)
    const firstToken = tokenFromLink(mail.link)
    const [stored] = await invitesOf(email)
    assert.equal(stored.status, 'pending')
    assert.equal(stored.token_hash, createHash('sha256').update(firstToken).digest('hex'))
    assert.equal(JSON.stringify(stored).includes(firstToken), false, 'o banco não guarda o token')

    // Segundo convite para o mesmo e-mail pendente: aviso no campo.
    const duplicate = await request('/admin/invites', 'POST', { name: 'Outra', email }, tokens.admin)
    assert.equal(duplicate.status, 409)
    assert.equal(duplicate.body.errors[0].field, 'email')

    const team = await request('/admin/invites', 'GET', undefined, tokens.admin)
    assert.equal(team.status, 200)
    assert.deepEqual(team.body.data.admins.map(admin => admin.email), [emails.admin])
    assert.ok(team.body.data.invites.some(invite => invite.id === stored.id && invite.email === email))

    const lookup = await request('/invites/lookup', 'POST', { token: firstToken })
    assert.equal(lookup.status, 200)
    assert.deepEqual(lookup.body.data, { name: 'Nova Pessoa', email, expires_at: created.body.data.expires_at })

    // Reenviar: o anterior vira `superseded` e o link antigo não vale mais.
    const resent = await request(`/admin/invites/${stored.id}/resend`, 'POST', undefined, tokens.admin)
    assert.equal(resent.status, 201, JSON.stringify(resent.body))
    assert.notEqual(resent.body.data.id, stored.id)
    const [latest] = await outbox(email)
    const secondToken = tokenFromLink(latest.link)
    assert.notEqual(secondToken, firstToken)
    const afterResend = await invitesOf(email)
    assert.deepEqual(afterResend.map(row => row.status), ['superseded', 'pending'])
    assert.equal(afterResend[1].previous_invite_id, stored.id)
    const oldLink = await request('/invites/lookup', 'POST', { token: firstToken })
    assert.equal(oldLink.status, 410)
    assert.equal(oldLink.body.code, 'invite_not_valid')
    assert.equal(oldLink.body.message, 'Este convite não vale mais. Peça um novo convite a alguém da equipe.')
    assert.equal((await request(`/admin/invites/${stored.id}/resend`, 'POST', undefined, tokens.admin)).status, 409)
    assert.equal((await request('/invites/lookup', 'POST', { token: secondToken })).status, 200)

    // Cancelar um segundo convite.
    const otherEmail = `cancelar-${randomBytes(3).toString('hex')}@mygroomer.test`
    const other = await request('/admin/invites', 'POST', { name: 'Cancelada', email: otherEmail }, tokens.admin)
    assert.equal(other.status, 201)
    const otherToken = tokenFromLink((await outbox(otherEmail))[0].link)
    const cancelled = await request(`/admin/invites/${other.body.data.id}/cancel`, 'POST', undefined, tokens.admin)
    assert.equal(cancelled.status, 200)
    assert.equal((await invitesOf(otherEmail))[0].status, 'cancelled')
    assert.equal((await request('/invites/lookup', 'POST', { token: otherToken })).status, 410)
    assert.equal((await request('/invites/accept', 'POST', { token: otherToken, name: 'X', password: STRONG_PASSWORD })).status, 410)
    assert.equal((await request(`/admin/invites/${other.body.data.id}/cancel`, 'POST', undefined, tokens.admin)).status, 409)
    assert.equal((await request(`/admin/invites/${randomUUID()}/cancel`, 'POST', undefined, tokens.admin)).status, 404)
    const listed = (await request('/admin/invites', 'GET', undefined, tokens.admin)).body.data.invites
    assert.equal(listed.some(invite => invite.email === otherEmail), false, 'cancelado sai da lista de pendentes')

    // Rastro (AC-06).
    const createRows = await auditOf('admin.invite.create')
    assert.ok(createRows.some(row => row.target_type === 'admin_invite' && row.target_id === stored.id && row.actor_id === ids.admin))
    const resendRows = await auditOf('admin.invite.resend')
    assert.ok(resendRows.some(row => row.target_id === resent.body.data.id && row.changes.previous_invite_id === stored.id && row.actor_id === ids.admin))
    const cancelRows = await auditOf('admin.invite.cancel')
    assert.ok(cancelRows.some(row => row.target_id === other.body.data.id && row.actor_id === ids.admin))

    acceptedEmail = email
    acceptedToken = secondToken
})

test('accept creates a new admin with the signup password rule and returns a session (AC-03, AC-06)', async () => {
    assert.ok(acceptedToken)
    // Senha fraca: mesmas mensagens do cadastro.
    const weak = await request('/invites/accept', 'POST', { token: acceptedToken, name: 'Nova Pessoa', password: 'fraca' })
    assert.equal(weak.status, 400)
    assert.ok(weak.body.errors.some(error => error.field === 'password' && error.message === 'A senha deve ter pelo menos 8 caracteres'))
    const noSymbol = await request('/invites/accept', 'POST', { token: acceptedToken, name: 'Nova Pessoa', password: 'Equipe2026' })
    assert.equal(noSymbol.status, 400)
    assert.ok(noSymbol.body.errors.some(error => error.message === 'A senha deve ter pelo menos um caractere especial'))
    assert.deepEqual(await roleOf(acceptedEmail), [])

    const accepted = await request('/invites/accept', 'POST', { token: acceptedToken, name: 'Nova Pessoa da Equipe', password: STRONG_PASSWORD })
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body))
    assert.ok(accepted.body.token)
    assert.equal(accepted.body.user.role, 'admin')
    assert.equal(accepted.body.user.email, acceptedEmail)
    assert.equal(accepted.body.user.name, 'Nova Pessoa da Equipe')
    assert.equal(accepted.body.user.password, undefined)
    assert.deepEqual(await roleOf(acceptedEmail), ['admin'])

    // A sessão devolvida entra direto na área de admin.
    const team = await request('/admin/invites', 'GET', undefined, accepted.body.token)
    assert.equal(team.status, 200)
    assert.ok(team.body.data.admins.some(admin => admin.email === acceptedEmail))
    assert.equal(team.body.data.invites.some(invite => invite.email === acceptedEmail), false)
    // E o login normal funciona com a senha definida.
    const login = await request('/auth/login', 'POST', { email: acceptedEmail, password: STRONG_PASSWORD })
    assert.equal(login.status, 200)
    assert.equal(login.body.user.role, 'admin')

    // Uso único.
    const again = await request('/invites/accept', 'POST', { token: acceptedToken, name: 'Outra', password: STRONG_PASSWORD })
    assert.equal(again.status, 410)
    assert.equal((await request('/invites/lookup', 'POST', { token: acceptedToken })).status, 410)
    const [row] = (await invitesOf(acceptedEmail)).filter(invite => invite.status === 'accepted')
    assert.equal(row.accepted_user_id, accepted.body.user.id)

    // Rastro: o autor é a própria conta criada.
    const rows = await auditOf('admin.invite.accept')
    assert.ok(rows.some(entry => entry.target_id === row.id && entry.actor_id === accepted.body.user.id && entry.actor_name === 'Nova Pessoa da Equipe'))

    // Convidar de novo um e-mail que já virou admin: recusado no campo.
    const reinvite = await request('/admin/invites', 'POST', { name: 'De novo', email: acceptedEmail }, tokens.admin)
    assert.equal(reinvite.status, 409)
    assert.equal(reinvite.body.errors[0].field, 'email')
})

test('unknown, malformed and expired links say the invite is no longer valid (AC-03)', async () => {
    for (const token of ['', 'abc', 'z'.repeat(64), randomBytes(32).toString('hex')]) {
        const response = await request('/invites/lookup', 'POST', { token })
        assert.equal(response.status, 410, token)
        assert.equal(response.body.code, 'invite_not_valid')
    }
    const expiredToken = randomBytes(32).toString('hex')
    const email = `vencido-${randomBytes(3).toString('hex')}@mygroomer.test`
    await pool.query(
        `INSERT INTO admin_invites(name, email, token_hash, expires_at, invited_by) VALUES ('Vencida', $1, $2, now() - interval '1 minute', $3)`,
        [email, createHash('sha256').update(expiredToken).digest('hex'), ids.admin],
    )
    assert.equal((await request('/invites/lookup', 'POST', { token: expiredToken })).status, 410)
    const accept = await request('/invites/accept', 'POST', { token: expiredToken, name: 'Vencida', password: STRONG_PASSWORD })
    assert.equal(accept.status, 410)
    assert.deepEqual(await roleOf(email), [])
    // Vencido continua na lista como pendente marcado `expired`, para o admin reenviar.
    const listed = (await request('/admin/invites', 'GET', undefined, tokens.admin)).body.data.invites.find(invite => invite.email === email)
    assert.equal(listed.expired, true)
    const resent = await request(`/admin/invites/${listed.id}/resend`, 'POST', undefined, tokens.admin)
    assert.equal(resent.status, 201)
    assert.equal(resent.body.data.expired, false)
})

test('first admin from FIRST_ADMIN_EMAIL: only without an active admin, never logged (AC-07, D16)', async () => {
    const { ensureFirstAdminInvite } = require('../dist/modules/admin-invites/admin-invites.service')
    const { logger } = require('../dist/config/logger.config')
    const winston = require('winston')
    let logged = ''
    const capture = new winston.transports.Stream({
        stream: new Writable({ write(chunk, _encoding, done) { logged += chunk.toString(); done() } }),
    })
    logger.add(capture)
    const firstEmail = `primeiro-${randomBytes(3).toString('hex')}@mygroomer.test`
    try {
        // Variável vazia: nada.
        delete process.env.FIRST_ADMIN_EMAIL
        assert.equal(await ensureFirstAdminInvite(), 'disabled')
        process.env.FIRST_ADMIN_EMAIL = '   '
        assert.equal(await ensureFirstAdminInvite(), 'disabled')

        // Com admin ativo: nada.
        process.env.FIRST_ADMIN_EMAIL = ` ${firstEmail.toUpperCase()} `
        assert.equal(await ensureFirstAdminInvite(), 'admin_exists')
        assert.deepEqual(await invitesOf(firstEmail), [])

        // Sem admin ativo (contas admin viram tutor só neste banco descartável): cria o convite.
        const admins = (await pool.query("SELECT id FROM users WHERE role = 'admin'")).rows.map(row => row.id)
        await pool.query("UPDATE users SET role = 'customer' WHERE role = 'admin'")
        assert.equal(await ensureFirstAdminInvite(), 'invited')
        const [invite] = await invitesOf(firstEmail)
        assert.equal(invite.source, 'bootstrap')
        assert.equal(invite.invited_by, null)
        assert.equal(invite.name, null)
        assert.equal(invite.status, 'pending')
        // Segundo boot com o convite ainda válido: nada de novo.
        assert.equal(await ensureFirstAdminInvite(), 'invite_pending')
        assert.equal((await invitesOf(firstEmail)).length, 1)

        // E-mail inválido ou já cadastrado: nada, e nenhuma conta é promovida.
        process.env.FIRST_ADMIN_EMAIL = 'sem-arroba'
        assert.equal(await ensureFirstAdminInvite(), 'invalid')
        process.env.FIRST_ADMIN_EMAIL = emails.tutor
        assert.equal(await ensureFirstAdminInvite(), 'email_in_use')
        assert.deepEqual(await roleOf(emails.tutor), ['customer'])

        // O link do convite de boot cria o primeiro admin.
        const [mail] = require('../dist/modules/admin-invites/admin-invites.emails').readLocalInviteOutbox(firstEmail)
        const accepted = await request('/invites/accept', 'POST', { token: tokenFromLink(mail.link), name: 'Primeira Admin', password: STRONG_PASSWORD })
        assert.equal(accepted.status, 201, JSON.stringify(accepted.body))
        assert.equal(accepted.body.user.role, 'admin')
        const acceptRow = (await auditOf('admin.invite.accept')).find(row => row.target_id === invite.id)
        assert.equal(acceptRow.actor_id, accepted.body.user.id)

        // Agora há admin ativo: o boot seguinte não faz nada.
        process.env.FIRST_ADMIN_EMAIL = firstEmail
        assert.equal(await ensureFirstAdminInvite(), 'admin_exists')

        await pool.query("UPDATE users SET role = 'admin' WHERE id = ANY($1::uuid[])", [admins])
    } finally {
        logger.remove(capture)
        delete process.env.FIRST_ADMIN_EMAIL
    }
    assert.ok(logged.includes('First admin invite created'), 'o boot registra o resultado')
    assert.equal(logged.toLowerCase().includes(firstEmail), false, 'o e-mail do primeiro admin não aparece no log')
    assert.equal(logged.includes(emails.tutor), false)
    assert.equal(logged.includes('sem-arroba'), false)
})
