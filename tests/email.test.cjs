// 073: SMTP da Hostinger e modelo padrão de e-mail. Roda sobre `dist/` (rode `npm run build` antes).
const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const net = require('node:net')
const nodemailer = require('nodemailer')

process.env.NODE_ENV = 'test'
process.env.LOCAL_TEST_MODE = 'true'
process.env.CLIENT_URL = 'https://app.tiodepet.test'

const { smtpConfig, resolveRecipient, HOSTINGER_SMTP_HOST } = require('../dist/integrations/email/smtp.config')
const email = require('../dist/integrations/email/email')
const { renderEmail } = require('../dist/integrations/email/layout')
const { adminInviteEmail } = require('../dist/modules/admin-invites/admin-invites.emails')
const { accountStatusEmail } = require('../dist/modules/admin-users/admin-users.emails')
const { reviewHiddenEmail } = require('../dist/modules/admin-reviews/admin-reviews.emails')

const SMTP_KEYS = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM_ADDRESS', 'MAIL_FROM_NAME', 'MAIL_REPLY_TO', 'MAIL_REDIRECT_TO']

beforeEach(() => {
    email.setEmailTransportFactoryForTests(null)
    for (const key of SMTP_KEYS) delete process.env[key]
    process.env.NODE_ENV = 'test'
    process.env.LOCAL_TEST_MODE = 'true'
})

const withCredentials = () => {
    process.env.SMTP_USER = 'contato@tiodepet.test'
    process.env.SMTP_PASS = 'not-a-real-password'
}

test('AC-01: Hostinger defaults — smtp.hostinger.com on 465 with SSL', () => {
    withCredentials()
    const config = smtpConfig()
    assert.equal(config.host, HOSTINGER_SMTP_HOST)
    assert.equal(config.host, 'smtp.hostinger.com')
    assert.equal(config.port, 465)
    assert.equal(config.secure, true)
    assert.equal(config.requireTLS, false)
    assert.deepEqual(config.auth, { user: 'contato@tiodepet.test', pass: 'not-a-real-password' })
})

test('AC-01: port 587 uses STARTTLS and host/port can be overridden', () => {
    withCredentials()
    process.env.SMTP_HOST = 'smtp.example.test'
    process.env.SMTP_PORT = '587'
    const config = smtpConfig()
    assert.equal(config.host, 'smtp.example.test')
    assert.equal(config.port, 587)
    assert.equal(config.secure, false)
    assert.equal(config.requireTLS, true)
    process.env.SMTP_PORT = '2525'
    assert.equal(smtpConfig().secure, false)
    process.env.SMTP_SECURE = 'true'
    assert.equal(smtpConfig().secure, true)
    delete process.env.SMTP_SECURE
    process.env.SMTP_PORT = 'abc'
    assert.throws(() => smtpConfig(), /SMTP_PORT/)
    for (const [port, secure] of [['465', 'yes'], ['465', 'false'], ['587', 'true']]) {
        process.env.SMTP_PORT = port
        process.env.SMTP_SECURE = secure
        assert.throws(() => smtpConfig(), /SMTP_SECURE/, `${port}/${secure}`)
    }
})

test('AC-02: sender is the authenticated mailbox, named Tio de Pet, with optional reply-to', () => {
    withCredentials()
    let config = smtpConfig()
    assert.deepEqual(config.from, { name: 'Tio de Pet', address: 'contato@tiodepet.test' })
    assert.equal(config.replyTo, null)
    process.env.MAIL_FROM_ADDRESS = 'nao-responda@tiodepet.test'
    process.env.MAIL_REPLY_TO = 'equipe@tiodepet.test'
    config = smtpConfig()
    assert.equal(config.from.address, 'nao-responda@tiodepet.test')
    const message = email.buildMailMessage(config, 'ana@example.test', email.passwordResetEmail('tok'))
    assert.equal(message.replyTo, 'equipe@tiodepet.test')
    assert.equal(message.to, 'ana@example.test')
})

test('AC-03: outside production every email goes to MAIL_REDIRECT_TO; without it, sending is refused', () => {
    assert.throws(() => resolveRecipient('ana@example.test'), /MAIL_REDIRECT_TO/)
    process.env.MAIL_REDIRECT_TO = 'caixa-teste@tiodepet.test'
    assert.equal(resolveRecipient('ana@example.test'), 'caixa-teste@tiodepet.test')
    process.env.NODE_ENV = 'production'
    assert.equal(resolveRecipient('ana@example.test'), 'ana@example.test')
})

test('AC-04: local mode sends nothing and needs no credentials', async () => {
    const result = await email.sendEmail('ana@example.test', email.passwordResetEmail('tok'))
    assert.equal(result.id, 'local-test-email-not-sent')
})

test('AC-05: outside local mode, missing credentials fail clearly without leaking values', async () => {
    process.env.LOCAL_TEST_MODE = 'false'
    process.env.SMTP_USER = 'contato@tiodepet.test'
    await assert.rejects(email.sendEmail('ana@example.test', email.passwordResetEmail('tok')), (error) => {
        assert.equal(error.statusCode ?? error.status, 503)
        assert.match(error.message, /SMTP_USER and SMTP_PASS/)
        assert.doesNotMatch(error.message, /contato@tiodepet\.test/)
        return true
    })
})

test('AC-05: an SMTP failure becomes a 500 without the password in the message', async () => {
    const server = net.createServer()
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    await new Promise(resolve => server.close(resolve)) // porta fechada: conexão recusada
    process.env.LOCAL_TEST_MODE = 'false'
    withCredentials()
    process.env.SMTP_HOST = '127.0.0.1'
    process.env.SMTP_PORT = String(port)
    process.env.SMTP_SECURE = 'true'
    process.env.MAIL_REDIRECT_TO = 'caixa-teste@tiodepet.test'
    await assert.rejects(email.sendEmail('ana@example.test', email.passwordResetEmail('tok')), (error) => {
        assert.equal(error.statusCode ?? error.status, 500)
        assert.doesNotMatch(error.message, /not-a-real-password/)
        return true
    })
})

test('AC-06: the standard template has header, body, footer, preheader and a text version', () => {
    const rendered = renderEmail({
        subject: 'Assunto <teste>',
        preheader: 'Resumo & prévia',
        greetingName: 'Ana <script>',
        blocks: [
            { type: 'paragraph', text: 'Primeiro parágrafo <b>sem HTML</b>.' },
            { type: 'field', label: 'Motivo', value: 'Foto "escura"' },
            { type: 'action', label: 'Abrir app', url: 'https://app.tiodepet.test/x?a=1&b=2' },
            { type: 'note', text: 'Nota final.' },
        ],
    }, new Date('2026-12-12T12:00:00Z'))
    assert.equal(rendered.subject, 'Assunto <teste>')
    for (const section of ['header', 'body', 'footer']) {
        assert.match(rendered.html, new RegExp(`data-email-section="${section}"`))
    }
    assert.match(rendered.html, /^<!DOCTYPE html>/)
    assert.match(rendered.html, /<html lang="pt-BR">/)
    assert.match(rendered.html, /Resumo &amp; prévia/)
    assert.match(rendered.html, /Olá, Ana &lt;script&gt;\./)
    assert.doesNotMatch(rendered.html, /<script>|<b>sem HTML<\/b>/)
    assert.match(rendered.html, /Foto &quot;escura&quot;/)
    assert.match(rendered.html, /href="https:\/\/app\.tiodepet\.test\/x\?a=1&amp;b=2"/)
    assert.match(rendered.html, /#C42D6F/)
    assert.match(rendered.html, /© 2026 Tio de Pet/)
    assert.match(rendered.text, /^Tio de Pet\n\nOlá, Ana <script>\./)
    assert.match(rendered.text, /Motivo: Foto "escura"/)
    assert.match(rendered.text, /Abrir app: https:\/\/app\.tiodepet\.test\/x\?a=1&b=2/)
    assert.match(rendered.text, /© 2026 Tio de Pet/)
    assert.doesNotMatch(rendered.text, /<p\b|<table\b|<a\b|&amp;|&lt;/)
})

test('AC-06: an action URL that is not http(s) is never a link', () => {
    const rendered = renderEmail({ subject: 'S', preheader: 'P', greetingName: null, blocks: [{ type: 'action', label: 'Abrir', url: 'javascript:alert(1)' }] })
    assert.doesNotMatch(rendered.html, /href="javascript:/)
    assert.match(rendered.html, /Olá\./)
})

test('AC-06: the MIME message carries both HTML and text parts from the mailbox sender', async () => {
    withCredentials()
    const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' })
    const info = await transport.sendMail(email.buildMailMessage(smtpConfig(), 'ana@example.test', email.emailVerificationEmail('abc')))
    const raw = info.message.toString()
    assert.match(raw, /multipart\/alternative/)
    assert.match(raw, /Content-Type: text\/plain/)
    assert.match(raw, /Content-Type: text\/html/)
    assert.match(raw, /From: Tio de Pet <contato@tiodepet\.test>/)
})

test('AC-07: every current email uses the standard template and keeps its subject', () => {
    const cases = [
        [email.passwordResetEmail('tok'), 'Redefinir senha do Tio de Pet', 'https://app.tiodepet.test/reset-password?token=tok'],
        [email.emailVerificationEmail('tok'), 'Confirme seu e-mail no Tio de Pet', 'https://app.tiodepet.test/verify-email?token=tok'],
        [email.providerVerificationDecisionEmail('Ana', 'approved', null), 'Seu cadastro foi aprovado', null],
        [email.providerVerificationDecisionEmail('Ana', 'changes_requested', 'Foto'), 'Seu cadastro precisa de ajustes', null],
        [adminInviteEmail(null, 'https://app.tiodepet.test/convite/tok'), 'Convite para a equipe do Tio de Pet', 'https://app.tiodepet.test/convite/tok'],
        [accountStatusEmail('Ana', 'suspended', 'Spam'), 'Sua conta no Tio de Pet foi suspensa', null],
        [accountStatusEmail('Ana', 'reactivated', 'Revisado'), 'Sua conta no Tio de Pet foi reativada', null],
        [reviewHiddenEmail('Ana', 'Bia', 'offensive'), 'Sua avaliação no Tio de Pet foi ocultada', null],
    ]
    for (const [rendered, subject, link] of cases) {
        assert.equal(rendered.subject, subject)
        assert.match(rendered.html, /data-email-section="header"/)
        assert.match(rendered.html, /data-email-section="footer"/)
        assert.ok(rendered.text.length > 0)
        if (link) {
            assert.ok(rendered.html.includes(`href="${link}"`), `${subject}: button link`)
            assert.ok(rendered.text.includes(link), `${subject}: text link`)
        }
    }
})

test('AC-03: a real send goes to MAIL_REDIRECT_TO outside production, reusing the cached transport', async () => {
    process.env.LOCAL_TEST_MODE = 'false'
    withCredentials()
    process.env.MAIL_REDIRECT_TO = 'caixa-teste@tiodepet.test'
    const sent = []
    let created = 0
    email.setEmailTransportFactoryForTests(() => {
        created += 1
        const stream = nodemailer.createTransport({ streamTransport: true, buffer: true })
        return { sendMail: async (message) => { sent.push(message); return stream.sendMail(message) } }
    })
    await email.sendEmail('ana@example.test', email.passwordResetEmail('tok'))
    await email.sendEmail('bia@example.test', email.passwordResetEmail('tok'))
    assert.deepEqual(sent.map(message => message.to), ['caixa-teste@tiodepet.test', 'caixa-teste@tiodepet.test'])
    assert.equal(created, 1)
    process.env.SMTP_PASS = 'another-password'
    await email.sendEmail('ana@example.test', email.passwordResetEmail('tok'))
    assert.equal(created, 2, 'a new password recreates the transport')
    delete process.env.MAIL_REDIRECT_TO
    await assert.rejects(email.sendEmail('ana@example.test', email.passwordResetEmail('tok')), /MAIL_REDIRECT_TO/)
    assert.equal(sent.length, 3)
})

test('AC-05: the failure log carries only code, response code and command', async () => {
    process.env.LOCAL_TEST_MODE = 'false'
    withCredentials()
    process.env.MAIL_REDIRECT_TO = 'caixa-teste@tiodepet.test'
    email.setEmailTransportFactoryForTests(() => ({
        sendMail: async () => {
            const error = new Error('553 sender contato@tiodepet.test not-a-real-password rejected')
            Object.assign(error, { code: 'EENVELOPE', responseCode: 553, command: 'MAIL FROM', response: '553 contato@tiodepet.test' })
            throw error
        },
    }))
    const { logger } = require('../dist/config/logger.config')
    const original = logger.error
    const calls = []
    logger.error = (...args) => { calls.push(args) }
    try {
        await assert.rejects(email.sendEmail('ana@example.test', email.passwordResetEmail('tok')), /Failed to send email/)
    } finally {
        logger.error = original
    }
    assert.equal(calls.length, 1)
    const logged = JSON.stringify(calls[0])
    assert.match(logged, /EENVELOPE/)
    assert.match(logged, /553/)
    assert.match(logged, /MAIL FROM/)
    assert.doesNotMatch(logged, /not-a-real-password|contato@tiodepet\.test|caixa-teste/)
})

test('boot outside local mode requires an http(s) CLIENT_URL for email links', () => {
    const runtime = require('../dist/config/runtime.config')
    const saved = { ...process.env }
    Object.assign(process.env, { LOCAL_TEST_MODE: 'false', DATABASE_URL: 'postgresql://h/db', REDIS_URL: 'redis://h', RABBITMQ_URL: 'amqp://h', JWT_SECRET: 'x'.repeat(40), CLIENT_URL: '' })
    try {
        assert.throws(() => runtime.validateRuntime(), /CLIENT_URL/)
    } finally {
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
        Object.assign(process.env, saved)
    }
})
