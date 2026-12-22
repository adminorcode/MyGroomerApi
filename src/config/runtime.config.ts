import 'dotenv/config'
import { AppError } from '../shared/errors'

/** Foto do pet é opcional só no desenvolvimento local (`mygroomer_dev`). Teste e produção exigem. */
export const isPetPhotoRequired = (): boolean => {
    const env = process.env.NODE_ENV ?? ''
    if (env === 'production' || env === 'test') return true
    if (!isLocalTestMode()) return env !== 'development'
    return localDatabaseName() !== 'mygroomer_dev'
}

export const isLocalTestMode = (): boolean => {
    const enabled = process.env.LOCAL_TEST_MODE === 'true'
    if (enabled && !['development', 'test'].includes(process.env.NODE_ENV ?? '')) {
        throw new Error('LOCAL_TEST_MODE requires NODE_ENV=development or test')
    }
    return enabled
}

export const isGoogleAuthEnabled = (): boolean => !isLocalTestMode() && Boolean(
    process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_CALLBACK_URL
)

export const assertPaymentsEnabled = (): void => {
    if (isLocalTestMode()) {
        throw new AppError('Payments are disabled in local test mode', 503)
    }
}

export const validateRuntime = (): void => {
    isLocalTestMode()
    if (isLocalTestMode()) assertLocalTestDatabase()
    for (const name of ['DATABASE_URL', 'REDIS_URL', 'RABBITMQ_URL', 'JWT_SECRET']) {
        if (!process.env[name]?.trim()) throw new Error(`Missing required configuration: ${name}`)
    }
    if (process.env.JWT_SECRET!.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters')
    // 073: os links dos e-mails (senha, confirmação, convite) usam CLIENT_URL; sem http(s) saem sem botão.
    if (!isLocalTestMode() && !/^https?:\/\//i.test(process.env.CLIENT_URL?.trim() ?? '')) {
        throw new Error('CLIENT_URL must be an http(s) URL outside local test mode')
    }
    if (!isLocalTestMode() && !isGoogleAuthEnabled() && !isGoogleAuthOptional()) {
        throw new Error('Configure Google OAuth, set GOOGLE_AUTH_OPTIONAL=true or enable LOCAL_TEST_MODE for local development')
    }
}

/** Homologação sem client OAuth: a API sobe e o login fica só por e-mail e senha. */
export const isGoogleAuthOptional = (): boolean => process.env.GOOGLE_AUTH_OPTIONAL === 'true'

const localHosts = ['localhost', '127.0.0.1', '[::1]']
const localDatabaseNames = new Set(['mygroomer_dev', 'mygroomer_e2e'])
// Slots de e2e para agentes em paralelo: mygroomer_e2e_1, mygroomer_e2e_2…
const e2eDatabaseName = /^mygroomer_e2e(?:_[1-9]\d?)?$/
const isLocalDatabaseName = (name: string): boolean => localDatabaseNames.has(name) || e2eDatabaseName.test(name)

export const localDatabaseName = (): string => new URL(process.env.DATABASE_URL ?? '').pathname.replace(/^\//, '')

const assertLocalHost = (database: URL): void => {
    if (!localHosts.includes(database.hostname)) {
        throw new Error('Demo data is restricted to a local database')
    }
}

export const assertLocalTestDatabase = (): void => {
    if (!isLocalTestMode()) throw new Error('Demo data requires LOCAL_TEST_MODE=true')
    const database = new URL(process.env.DATABASE_URL ?? '')
    assertLocalHost(database)
    if (!isLocalDatabaseName(database.pathname.replace(/^\//, ''))) {
        throw new Error('Demo data is restricted to the local mygroomer_dev or mygroomer_e2e database')
    }
}

export const assertE2eDatabase = (): void => {
    if (!isLocalTestMode()) throw new Error('E2E reset requires LOCAL_TEST_MODE=true')
    const database = new URL(process.env.DATABASE_URL ?? '')
    assertLocalHost(database)
    if (!e2eDatabaseName.test(database.pathname.replace(/^\//, ''))) {
        throw new Error('E2E reset is restricted to the local mygroomer_e2e database')
    }
}

/**
 * 070 (D16): e-mail do primeiro admin. No boot sem admin ativo, a API convida este e-mail.
 * Vazio ou ausente: nada acontece. O valor nunca vai para log.
 */
export const firstAdminEmail = (): string | null => {
    const value = process.env.FIRST_ADMIN_EMAIL?.trim().toLowerCase()
    return value ? value : null
}
