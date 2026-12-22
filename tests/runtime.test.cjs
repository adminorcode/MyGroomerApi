const { test } = require('node:test')
const assert = require('node:assert/strict')
process.env.NODE_ENV = 'test'
process.env.LOCAL_TEST_MODE = 'true'
const runtime = require('../dist/config/runtime.config')

test('migration checksums tolerate checkout line endings but reject SQL changes', () => {
    const { migrationChecksums } = require('../dist/scripts/migration-checksum')
    const lf = migrationChecksums('SELECT 1;\nSELECT 2;\n')
    const crlf = migrationChecksums('SELECT 1;\r\nSELECT 2;\r\n')
    assert.equal(lf.checksum, crlf.checksum)
    assert.ok(lf.compatible.has(crlf.checksum))
    assert.ok(!lf.compatible.has(migrationChecksums('SELECT 3;\n').checksum))
})

test('pet photo is optional only while developing on the local database', () => {
    const originalEnv = process.env.NODE_ENV
    const originalUrl = process.env.DATABASE_URL
    process.env.NODE_ENV = 'development'
    process.env.LOCAL_TEST_MODE = 'true'
    process.env.DATABASE_URL = 'postgresql://127.0.0.1:5433/mygroomer_dev'
    assert.equal(runtime.isPetPhotoRequired(), false)
    process.env.DATABASE_URL = 'postgresql://127.0.0.1:5433/mygroomer_e2e'
    assert.equal(runtime.isPetPhotoRequired(), true)
    process.env.NODE_ENV = 'test'
    assert.equal(runtime.isPetPhotoRequired(), true)
    process.env.NODE_ENV = 'production'
    assert.equal(runtime.isPetPhotoRequired(), true)
    process.env.NODE_ENV = originalEnv
    process.env.DATABASE_URL = originalUrl
})

test('local mode cannot run in production', () => {
    process.env.NODE_ENV = 'production'
    assert.throws(() => runtime.isLocalTestMode(), /requires NODE_ENV/)
    process.env.NODE_ENV = 'test'
    assert.equal(runtime.isLocalTestMode(), true)
    assert.equal(runtime.isGoogleAuthEnabled(), false)
})

test('production requires Google OAuth unless GOOGLE_AUTH_OPTIONAL is set', () => {
    const saved = { ...process.env }
    Object.assign(process.env, {
        NODE_ENV: 'production', LOCAL_TEST_MODE: 'false',
        DATABASE_URL: 'postgresql://postgres:5432/tiodepet', REDIS_URL: 'redis://redis:6379',
        RABBITMQ_URL: 'amqp://rabbitmq:5672', JWT_SECRET: 'x'.repeat(32), CLIENT_URL: 'https://tiodepet.example',
        GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', GOOGLE_CALLBACK_URL: '', GOOGLE_AUTH_OPTIONAL: '',
    })
    try {
        assert.throws(() => runtime.validateRuntime(), /GOOGLE_AUTH_OPTIONAL/)
        process.env.GOOGLE_AUTH_OPTIONAL = 'true'
        assert.doesNotThrow(() => runtime.validateRuntime())
        assert.equal(runtime.isGoogleAuthEnabled(), false)
    } finally {
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
        Object.assign(process.env, saved)
    }
})

test('demo seed refuses nonlocal hosts and other databases', () => {
    const original = process.env.DATABASE_URL
    for (const url of ['postgresql://localhost/production', 'postgresql://external.example/mygroomer_dev']) {
        process.env.DATABASE_URL = url
        assert.throws(() => runtime.assertLocalTestDatabase(), /restricted/)
    }
    process.env.DATABASE_URL = 'postgresql://127.0.0.1:5433/mygroomer_dev'
    assert.doesNotThrow(() => runtime.assertLocalTestDatabase())
    process.env.DATABASE_URL = 'postgresql://127.0.0.1:5433/mygroomer_e2e'
    assert.doesNotThrow(() => runtime.assertLocalTestDatabase())
    assert.doesNotThrow(() => runtime.assertE2eDatabase())
    process.env.DATABASE_URL = 'postgresql://127.0.0.1:5433/mygroomer_dev'
    assert.throws(() => runtime.assertE2eDatabase(), /mygroomer_e2e/)
    process.env.DATABASE_URL = 'postgresql://external.example/mygroomer_e2e'
    assert.throws(() => runtime.assertE2eDatabase(), /restricted/)
    process.env.DATABASE_URL = original
})

test('all gateway entry points reject local mode before HTTP calls', async () => {
    const payments = require('../dist/integrations/payments/paystack-payment.gateway').paystackPaymentGateway
    const payouts = require('../dist/integrations/payouts/paystack-payout.gateway')
    for (const operation of [
        () => payments.initializePayment({ email: 'demo@example.test', amountMinor: 100, reference: 'local' }),
        () => payments.verifyPayment('local'),
        () => payments.refundPayment('local', 100),
        () => payouts.createPaystackTransferRecipient({}),
        () => payouts.initiatePaystackTransfer({}),
        () => require('../dist/modules/payout/payout.worker').startPayoutWorker(),
    ]) await assert.rejects(operation, /Payments are disabled/)
    assert.throws(() => require('../dist/modules/payout/payout.job').startPayoutCronJob(), /Payments are disabled/)
})

test('local email does not require provider credentials', async () => {
    delete process.env.SMTP_USER
    delete process.env.SMTP_PASS
    const result = await require('../dist/integrations/email/email').sendEmail('demo@example.test', { subject:'Test', html:'Test', text:'Test' })
    assert.equal(result.id, 'local-test-email-not-sent')
})

test('public registration cannot request admin', () => {
    const { registerAuthSchema } = require('../dist/modules/auth/auth.schemas')
    assert.equal(registerAuthSchema.safeParse({name:'Test',email:'admin@example.test',password:'LocalTest#2026',role:'admin'}).success, false)
})

test('tutor registration requires a valid phone and explicit consent', () => {
    const { registerAuthSchema } = require('../dist/modules/auth/auth.schemas')
    const password = 'LocalTest#2026'
    const base = { name:'Tutor', email:'tutor-new@example.test', password, role:'customer' }
    assert.equal(registerAuthSchema.safeParse(base).success, false)
    assert.equal(registerAuthSchema.safeParse({ ...base, phone_number:'+5511987654321' }).success, false)
    assert.equal(registerAuthSchema.safeParse({ ...base, phone_number:'11987654321', accepted_terms:true }).success, false)
    assert.equal(registerAuthSchema.safeParse({ ...base, phone_number:'+5511987654321', accepted_terms:false }).success, false)
    assert.equal(registerAuthSchema.safeParse({ ...base, phone_number:'+5511987654321', accepted_terms:true }).success, true)
    assert.equal(registerAuthSchema.safeParse({
        name:'Groomer', email:'groomer-new@example.test', password, role:'provider',
        payout_method:'mobile_money', momo_number:'+233200000000', momo_provider:'mtn', service_area:'Pinheiros'
    }).success, false)
    assert.equal(registerAuthSchema.safeParse({
        name:'Groomer Completo', email:'groomer-new@example.test', password, role:'provider',
        phone_number:'+5511987654321', registration:{
            document:'52998224725', experience:'Experiência com pets.', certifications:'Curso de banho e tosa.',
            professional_type_ids:['10000000-0000-4000-8000-000000000001'], attachments:[],
        },
    }).success, true)
})

test('local payment gateway is the fake and does not call Paystack', async () => {
    process.env.NODE_ENV = 'test'
    process.env.LOCAL_TEST_MODE = 'true'
    const { getPaymentGateway } = require('../dist/integrations/payments/payment-gateway')
    const gateway = getPaymentGateway()
    const initialized = await gateway.initializePayment({
        email: 'tutor@email.com',
        amountMinor: 0,
        reference: 'local-booking',
    })
    assert.equal(initialized.mode, 'disabled')
    assert.equal(initialized.authorizationUrl, null)
    await assert.rejects(() => gateway.verifyPayment('local'), /Payments are disabled/)
    await assert.rejects(() => gateway.refundPayment('local', 100), /Payments are disabled/)
    await assert.rejects(() => gateway.parseWebhook(Buffer.from('{}'), 'sig'), /Payments are disabled/)
})

test('paystack webhook rejects a signed success event that has no reference', async () => {
    process.env.PAYSTACK_SECRET_KEY = 'test-secret'
    const { createHmac } = require('crypto')
    const { paystackPaymentGateway } = require('../dist/integrations/payments/paystack-payment.gateway')
    const body = Buffer.from(JSON.stringify({ event: 'charge.success', data: {} }))
    const signature = createHmac('sha512', 'test-secret').update(body).digest('hex')
    await assert.rejects(() => paystackPaymentGateway.parseWebhook(body, signature), /Não foi possível confirmar o pagamento/)
    await assert.rejects(() => paystackPaymentGateway.parseWebhook(body, 'not-the-signature'), /Assinatura inválida/)
})

test('migrated modules keep payment boundaries and shared errors', () => {
    const fs = require('fs')
    const path = require('path')
    const src = path.join(__dirname, '../src')
    const errors = fs.readFileSync(path.join(src, 'shared/errors.ts'), 'utf8')
    assert.match(errors, /export class AppError/)
    assert.equal(fs.existsSync(path.join(src, 'middlewares')), false)
    for (const gone of ['controllers', 'services', 'validators', 'jobs', 'workers', 'queues']) {
        assert.equal(fs.existsSync(path.join(src, gone)), false, gone)
    }
    assert.deepEqual(fs.readdirSync(path.join(src, 'routes')), ['index.ts'])
    for (const vendor of ['paystack.utils.ts', 'email.utils.ts', 'cache.utils.ts', 'jwt.utils.ts', 'token.utils.ts', 'regex.utils.ts']) {
        assert.equal(fs.existsSync(path.join(src, 'utils', vendor)), false, vendor)
    }
    const files = []
    const walk = dir => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name)
            if (entry.isDirectory()) walk(full)
            else if (entry.name.endsWith('.ts')) files.push(full)
        }
    }
    walk(path.join(src, 'modules'))
    const repoImport = /from ['"][^'"]*\/([a-z-]+)\.repo['"]/
    for (const file of files) {
        const source = fs.readFileSync(file, 'utf8')
        const moduleName = path.basename(path.dirname(file))
        assert.equal(source.includes('paystack.utils'), false, file)
        assert.equal(source.includes('api.paystack.co'), false, file)
        // 073: e-mail só passa por integrations/email; módulo não importa o fornecedor.
        assert.doesNotMatch(source, /(from\s+|require\(\s*|import\(\s*)['"](resend|nodemailer)['"]/, file)
        const importedRepo = source.match(repoImport)
        if (importedRepo) assert.equal(importedRepo[1], moduleName, file)
    }
    const bookingService = fs.readFileSync(path.join(src, 'modules/booking/booking.service.ts'), 'utf8')
    assert.equal(bookingService.includes('withTransaction'), true)
    const bookingSlots = fs.readFileSync(path.join(src, 'modules/booking/booking-slots.service.ts'), 'utf8')
    assert.equal(bookingSlots.includes('pet.service'), true)
    assert.equal(bookingSlots.includes('provider.service'), true)
})

test('offer updates reject nonpositive prices and ownership changes', () => {
    const { updateProviderServiceSchema } = require('../dist/modules/provider/provider.schemas')
    assert.equal(updateProviderServiceSchema.safeParse({price:-1}).success, false)
    assert.equal(updateProviderServiceSchema.safeParse({price:1,provider_id:'another-provider'}).success, false)
    assert.equal(updateProviderServiceSchema.safeParse({price:85}).success, true)
})

const validPet = (extra = {}) => ({
    name: 'Thor', species: 'dog', breed: 'SRD', size: 'medium', age_years: 4, weight_kg: 12.5,
    vaccination_status: 'up_to_date', ...extra,
})
const petIssues = (body) => {
    const { savePetSchema } = require('../dist/modules/pet/pet.schemas')
    const result = savePetSchema.safeParse(body)
    return result.success ? [] : result.error.issues.map(issue => ({ field: issue.path.join('.'), message: issue.message }))
}

test('pet vaccination status is required with three answers', () => {
    const { savePetSchema } = require('../dist/modules/pet/pet.schemas')
    const { vaccination_status, ...withoutVaccination } = validPet()
    for (const body of [withoutVaccination, validPet({ vaccination_status: null }), validPet({ vaccination_status: 'yes' }), validPet({ vaccination_status: true })]) {
        assert.deepEqual(petIssues(body), [{ field: 'vaccination_status', message: 'Informe a vacinação' }])
    }
    for (const status of ['up_to_date', 'not_up_to_date', 'unknown']) {
        assert.equal(savePetSchema.safeParse(validPet({ vaccination_status: status })).data.vaccination_status, status)
    }
})

test('pet care items follow the plan 054 rules', () => {
    const { savePetSchema } = require('../dist/modules/pet/pet.schemas')
    assert.equal(savePetSchema.parse(validPet()).care, undefined)
    const parsed = savePetSchema.parse(validPet({ care: { items: [
        { kind: 'dryer_stress', detail: '   ' },
        { kind: 'allergy', detail: '  Shampoo com perfume  ' },
        { kind: 'stranger_agitation' },
    ] } }))
    assert.deepEqual(parsed.care, { nothing_to_report: false, items: [
        { kind: 'dryer_stress', detail: null },
        { kind: 'allergy', detail: 'Shampoo com perfume' },
        { kind: 'stranger_agitation', detail: null },
    ] })
    assert.deepEqual(savePetSchema.parse(validPet({ care: { nothing_to_report: true } })).care, { nothing_to_report: true, items: [] })
    assert.deepEqual(savePetSchema.parse(validPet({ care: { nothing_to_report: true, items: [] } })).care, { nothing_to_report: true, items: [] })

    assert.deepEqual(petIssues(validPet({ care: { items: [{ kind: 'allergy', detail: 'Pólen' }, { kind: 'allergy', detail: 'Frango' }] } })),
        [{ field: 'care.items.1.kind', message: 'Cada cuidado pode aparecer só uma vez' }])
    for (const [kind, message] of [['allergy', 'Informe qual alergia'], ['medication', 'Informe o remédio'], ['other', 'Informe o que o profissional precisa saber']]) {
        assert.deepEqual(petIssues(validPet({ care: { items: [{ kind, detail: '   ' }] } })), [{ field: 'care.items.0.detail', message }])
        assert.deepEqual(petIssues(validPet({ care: { items: [{ kind }] } })), [{ field: 'care.items.0.detail', message }])
    }
    assert.deepEqual(petIssues(validPet({ care: { items: [{ kind: 'other', detail: 'a'.repeat(501) }] } })),
        [{ field: 'care.items.0.detail', message: 'O detalhe deve ter no máximo 500 caracteres' }])
    assert.equal(petIssues(validPet({ care: { items: [{ kind: 'other', detail: ` ${'a'.repeat(500)} ` }] } })).length, 0)
    assert.deepEqual(petIssues(validPet({ care: { nothing_to_report: true, items: [{ kind: 'dryer_stress' }] } })),
        [{ field: 'care.nothing_to_report', message: 'Com "Nada a informar", não marque nenhum cuidado' }])
    assert.equal(petIssues(validPet({ care: { items: [{ kind: 'bath_fear' }] } }))[0].field, 'care.items.0.kind')
    const legacy = savePetSchema.parse(validPet({ notes: 'x', allergies: 'y', vaccination_up_to_date: true }))
    for (const key of ['notes', 'allergies', 'vaccination_up_to_date']) assert.equal(key in legacy, false, key)
})

test('pet care reads follow the order of the kind table', () => {
    const { presentCare } = require('../dist/modules/pet/pet.service')
    const care = presentCare(false, [
        { kind: 'other', detail: 'Observações: x' },
        { kind: 'senior_special_care', detail: null },
        { kind: 'allergy', detail: 'Pólen' },
        { kind: 'medication', detail: 'Apoquel' },
        { kind: 'stranger_agitation', detail: null },
        { kind: 'dryer_stress', detail: null },
    ])
    assert.deepEqual(care.items.map(item => item.kind), ['allergy', 'dryer_stress', 'stranger_agitation', 'medication', 'senior_special_care', 'other'])
    assert.deepEqual(presentCare(true, []), { nothing_to_report: true, items: [] })
})
