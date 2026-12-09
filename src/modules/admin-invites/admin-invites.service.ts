import bcrypt from 'bcrypt'
import crypto from 'crypto'
import { PoolClient } from 'pg'
import { logger } from '../../config/logger.config'
import { firstAdminEmail } from '../../config/runtime.config'
import { generateJwtToken } from '../../shared/auth/jwt'
import { databaseError, execute, sql } from '../../shared/db/drizzle'
import { withTransaction } from '../../shared/db/transaction'
import { AppError } from '../../shared/errors'
import { ADMIN_AUDIT_ACTIONS, ADMIN_AUDIT_TARGETS } from '../admin-audit/admin-audit.actions'
import { recordAdminAction } from '../admin-audit/admin-audit.service'
import { createUser } from '../auth/user.service'
import { Role, User } from '../auth/user.types'
import { ADMIN_INVITE_TTL_DAYS, InviteNoticeStatus, sendAdminInviteEmail } from './admin-invites.emails'
import { inviteEmailSchema, INVITE_TOKEN_PATTERN } from './admin-invites.schemas'

export type InviteStatus = 'pending' | 'accepted' | 'cancelled' | 'superseded'
export type InviteSource = 'admin' | 'bootstrap'

/** Mensagem única para link usado, vencido, cancelado, substituído ou inexistente (AC-03). */
export const INVITE_NOT_VALID_MESSAGE = 'Este convite não vale mais. Peça um novo convite a alguém da equipe.'
export const INVITE_NOT_VALID_CODE = 'invite_not_valid'
/** E-mail já cadastrado, com qualquer papel (AC-02, D14). */
export const EMAIL_IN_USE_MESSAGE = 'Este e-mail já tem uma conta no Tio de Pet. Convide outro e-mail.'
export const PENDING_INVITE_MESSAGE = 'Já existe um convite pendente para este e-mail. Use "Reenviar" na lista.'
export const NOT_PENDING_MESSAGE = 'Este convite não está mais pendente. Atualize a lista.'

/** Erro com campo, para a tela mostrar o aviso no próprio campo (AC-02, AC-mascara). */
export class InviteFieldError extends AppError {
    field: string
    constructor(field: string, message: string, statusCode = 409) {
        super(message, statusCode)
        this.field = field
    }
}

/** Link sem validade (usado, vencido, cancelado, substituído ou inexistente). */
export class InviteNotValidError extends AppError {
    code = INVITE_NOT_VALID_CODE
    constructor() {
        super(INVITE_NOT_VALID_MESSAGE, 410)
    }
}

export type AdminTeamMember = { id: string, name: string, email: string, created_at: string | null }

export type PendingInvite = {
    id: string
    name: string | null
    email: string
    source: InviteSource
    created_at: string
    expires_at: string
    expired: boolean
    invited_by_name: string | null
}

export type AdminTeam = { admins: AdminTeamMember[], invites: PendingInvite[] }

export type InviteActionResult = { invite: PendingInvite, notice_status: InviteNoticeStatus }

type InviteRow = {
    id: string
    name: string | null
    email: string
    status: InviteStatus
    source: InviteSource
    created_at: Date | string
    expires_at: Date | string
    invited_by_name?: string | null
}

const iso = (value: Date | string): string => new Date(value).toISOString()

const toPending = (row: InviteRow): PendingInvite => ({
    id: row.id,
    name: row.name,
    email: row.email,
    source: row.source,
    created_at: iso(row.created_at),
    expires_at: iso(row.expires_at),
    expired: new Date(row.expires_at).getTime() <= Date.now(),
    invited_by_name: row.invited_by_name ?? null,
})

export const hashInviteToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex')

const newToken = () => {
    const token = crypto.randomBytes(32).toString('hex')
    const expiresAt = new Date(Date.now() + ADMIN_INVITE_TTL_DAYS * 24 * 60 * 60 * 1000)
    return { token, hash: hashInviteToken(token), expiresAt }
}

const emailHasAccount = async (client: PoolClient | undefined, email: string): Promise<boolean> => {
    const result = await execute<{ found: boolean }>(client, sql`
        SELECT EXISTS (SELECT 1 FROM users WHERE lower(btrim(email)) = ${email}) AS found
    `)
    return result.rows[0]?.found === true
}

const insertInvite = async (
    client: PoolClient,
    input: { name: string | null, email: string, source: InviteSource, invitedBy: string | null, previousInviteId?: string | null },
) => {
    const { token, hash, expiresAt } = newToken()
    const result = await execute<InviteRow>(client, sql`
        INSERT INTO admin_invites (name, email, token_hash, source, expires_at, invited_by, previous_invite_id)
        VALUES (${input.name}, ${input.email}, ${hash}, ${input.source}, ${expiresAt}, ${input.invitedBy}, ${input.previousInviteId ?? null})
        RETURNING id, name, email, status, source, created_at, expires_at
    `)
    return { row: result.rows[0], token }
}

const isUniqueViolation = (error: unknown, constraint: string) => {
    const pg = databaseError(error)
    return pg.code === '23505' && pg.constraint === constraint
}

/** Admins ativos e convites pendentes (AC-01). Nenhuma ação de desativar/rebaixar existe (D15). */
export const getAdminTeam = async (): Promise<AdminTeam> => {
    const admins = await execute<{ id: string, name: string, email: string, created_at: Date | string | null }>(undefined, sql`
        SELECT id, name, email, created_at FROM users
        WHERE role = 'admin' AND suspended_at IS NULL
        ORDER BY created_at ASC NULLS FIRST, name ASC
    `)
    const invites = await execute<InviteRow>(undefined, sql`
        SELECT i.id, i.name, i.email, i.status, i.source, i.created_at, i.expires_at, u.name AS invited_by_name
        FROM admin_invites i
        LEFT JOIN users u ON u.id = i.invited_by
        WHERE i.status = 'pending'
        ORDER BY i.created_at DESC, i.id DESC
    `)
    return {
        admins: admins.rows.map(row => ({ ...row, created_at: row.created_at ? iso(row.created_at) : null })),
        invites: invites.rows.map(toPending),
    }
}

const withInviterName = async (row: InviteRow): Promise<PendingInvite> => {
    const result = await execute<{ invited_by_name: string | null }>(undefined, sql`
        SELECT u.name AS invited_by_name FROM admin_invites i LEFT JOIN users u ON u.id = i.invited_by WHERE i.id = ${row.id}
    `)
    return toPending({ ...row, invited_by_name: result.rows[0]?.invited_by_name ?? null })
}

/** Convidar (AC-01, AC-02): e-mail com conta, de qualquer papel, é recusado; nada é promovido (D14). */
export const createAdminInvite = async (actorId: string, input: { name: string, email: string }): Promise<InviteActionResult> => {
    let created: { row: InviteRow, token: string }
    try {
        created = await withTransaction(async client => {
            if (await emailHasAccount(client, input.email)) throw new InviteFieldError('email', EMAIL_IN_USE_MESSAGE)
            const invite = await insertInvite(client, { name: input.name, email: input.email, source: 'admin', invitedBy: actorId })
            await recordAdminAction(client, {
                actorId,
                action: ADMIN_AUDIT_ACTIONS.ADMIN_INVITE_CREATE,
                targetType: ADMIN_AUDIT_TARGETS.ADMIN_INVITE,
                targetId: invite.row.id,
                changes: { name: input.name, email: input.email, expires_at: iso(invite.row.expires_at) },
            })
            return invite
        })
    } catch (error) {
        if (isUniqueViolation(error, 'admin_invites_one_pending_per_email')) throw new InviteFieldError('email', PENDING_INVITE_MESSAGE)
        throw error
    }
    const notice = await sendAdminInviteEmail(created.row.email, created.row.name, created.token)
    return { invite: await withInviterName(created.row), notice_status: notice }
}

const lockPending = async (client: PoolClient, inviteId: string) => {
    const result = await execute<InviteRow>(client, sql`
        SELECT id, name, email, status, source, created_at, expires_at FROM admin_invites WHERE id = ${inviteId} FOR UPDATE
    `)
    const row = result.rows[0]
    if (!row) throw new AppError('Convite não encontrado.', 404)
    if (row.status !== 'pending') throw new AppError(NOT_PENDING_MESSAGE, 409)
    return row
}

/** Reenviar (AC-04): o convite anterior vira `superseded` e o link antigo deixa de valer. */
export const resendAdminInvite = async (actorId: string, inviteId: string): Promise<InviteActionResult> => {
    const created = await withTransaction(async client => {
        const previous = await lockPending(client, inviteId)
        if (await emailHasAccount(client, previous.email)) throw new AppError(EMAIL_IN_USE_MESSAGE, 409)
        await execute(client, sql`
            UPDATE admin_invites SET status = 'superseded', closed_at = now(), closed_by = ${actorId} WHERE id = ${previous.id}
        `)
        const invite = await insertInvite(client, {
            name: previous.name, email: previous.email, source: previous.source, invitedBy: actorId, previousInviteId: previous.id,
        })
        await recordAdminAction(client, {
            actorId,
            action: ADMIN_AUDIT_ACTIONS.ADMIN_INVITE_RESEND,
            targetType: ADMIN_AUDIT_TARGETS.ADMIN_INVITE,
            targetId: invite.row.id,
            changes: { email: previous.email, previous_invite_id: previous.id, expires_at: iso(invite.row.expires_at) },
        })
        return invite
    })
    const notice = await sendAdminInviteEmail(created.row.email, created.row.name, created.token)
    return { invite: await withInviterName(created.row), notice_status: notice }
}

/** Cancelar (AC-04): o link deixa de valer. */
export const cancelAdminInvite = async (actorId: string, inviteId: string): Promise<{ id: string }> => {
    await withTransaction(async client => {
        const invite = await lockPending(client, inviteId)
        await execute(client, sql`
            UPDATE admin_invites SET status = 'cancelled', closed_at = now(), closed_by = ${actorId} WHERE id = ${invite.id}
        `)
        await recordAdminAction(client, {
            actorId,
            action: ADMIN_AUDIT_ACTIONS.ADMIN_INVITE_CANCEL,
            targetType: ADMIN_AUDIT_TARGETS.ADMIN_INVITE,
            targetId: invite.id,
            changes: { email: invite.email },
        })
    })
    return { id: inviteId }
}

const findValidInvite = async (client: PoolClient | undefined, token: string, lock: boolean): Promise<InviteRow> => {
    if (!INVITE_TOKEN_PATTERN.test(token)) throw new InviteNotValidError()
    const result = await execute<InviteRow>(client, lock
        ? sql`SELECT id, name, email, status, source, created_at, expires_at FROM admin_invites WHERE token_hash = ${hashInviteToken(token)} FOR UPDATE`
        : sql`SELECT id, name, email, status, source, created_at, expires_at FROM admin_invites WHERE token_hash = ${hashInviteToken(token)}`)
    const row = result.rows[0]
    if (!row || row.status !== 'pending' || new Date(row.expires_at).getTime() <= Date.now()) throw new InviteNotValidError()
    return row
}

export type PublicInvite = { name: string | null, email: string, expires_at: string }

/** Consulta pública do link (tela `/convite/:token`). */
export const lookupInvite = async (token: string): Promise<PublicInvite> => {
    const row = await findValidInvite(undefined, token, false)
    return { name: row.name, email: row.email, expires_at: iso(row.expires_at) }
}

type SafeUser = Omit<User, 'password' | 'email_verification_token' | 'forgot_password_token'
    | 'suspended_at' | 'suspension_reason' | 'suspended_by' | 'account_notice_status' | 'account_notice_recorded_at'>

/**
 * Aceite (AC-03): cria a conta admin pelo serviço de usuário (`createUser`), marca o convite como usado,
 * grava no rastro com a própria conta como autora (AC-06) e devolve a sessão no mesmo formato do login.
 */
export const acceptAdminInvite = async (input: { token: string, name: string, password: string }) => {
    const hashed = await bcrypt.hash(input.password, 10)
    let user: User
    try {
        user = await withTransaction(async client => {
            const invite = await findValidInvite(client, input.token, true)
            if (await emailHasAccount(client, invite.email)) throw new AppError(EMAIL_IN_USE_MESSAGE, 409)
            const created = await createUser({
                name: input.name,
                email: invite.email,
                password: hashed,
                role: Role.ADMIN,
                // O e-mail foi comprovado pelo próprio link do convite.
                email_verified_at: new Date(),
            }, client)
            await execute(client, sql`
                UPDATE admin_invites SET status = 'accepted', accepted_at = now(), accepted_user_id = ${created.id} WHERE id = ${invite.id}
            `)
            await recordAdminAction(client, {
                actorId: created.id,
                action: ADMIN_AUDIT_ACTIONS.ADMIN_INVITE_ACCEPT,
                targetType: ADMIN_AUDIT_TARGETS.ADMIN_INVITE,
                targetId: invite.id,
                changes: { user_id: created.id, email: invite.email },
            })
            return created
        })
    } catch (error) {
        if (isUniqueViolation(error, 'users_email_key')) throw new AppError(EMAIL_IN_USE_MESSAGE, 409)
        throw error
    }
    const token = generateJwtToken({ id: user.id, role: user.role, email: user.email, name: user.name })
    const {
        password: _password, email_verification_token: _verification, forgot_password_token: _forgot,
        suspended_at: _suspendedAt, suspension_reason: _reason, suspended_by: _by,
        account_notice_status: _notice, account_notice_recorded_at: _noticeAt,
        ...safeUser
    } = user
    return { success: true, message: 'Convite aceito. Boas-vindas à equipe.', user: safeUser as SafeUser, token }
}

export type FirstAdminOutcome = 'disabled' | 'invalid' | 'admin_exists' | 'invite_pending' | 'email_in_use' | 'invited'

/**
 * D16 / AC-07: no boot, sem admin ativo e com `FIRST_ADMIN_EMAIL` preenchida, cria o convite (sem autor,
 * `source = 'bootstrap'`). Já existe admin ativo, variável vazia ou convite válido pendente: nada.
 * O e-mail nunca vai para o log; o resultado sai só como código.
 */
export const ensureFirstAdminInvite = async (): Promise<FirstAdminOutcome> => {
    const raw = firstAdminEmail()
    if (!raw) return 'disabled'
    const parsed = inviteEmailSchema.safeParse(raw)
    if (!parsed.success) {
        logger.warn('FIRST_ADMIN_EMAIL is not a valid e-mail; first admin invite skipped')
        return 'invalid'
    }
    const email = parsed.data
    const outcome = await withTransaction(async client => {
        // Serializa boots concorrentes (várias instâncias da API).
        await client.query("SELECT pg_advisory_xact_lock(hashtext('mygroomer:first-admin-invite'))")
        const admins = await execute<{ total: number }>(client, sql`
            SELECT count(*)::int AS total FROM users WHERE role = 'admin' AND suspended_at IS NULL
        `)
        if ((admins.rows[0]?.total ?? 0) > 0) return { status: 'admin_exists' as const }
        if (await emailHasAccount(client, email)) return { status: 'email_in_use' as const }
        const pending = await execute<{ id: string, expires_at: Date | string }>(client, sql`
            SELECT id, expires_at FROM admin_invites WHERE email = ${email} AND status = 'pending' FOR UPDATE
        `)
        const current = pending.rows[0]
        if (current && new Date(current.expires_at).getTime() > Date.now()) return { status: 'invite_pending' as const }
        if (current) {
            await execute(client, sql`UPDATE admin_invites SET status = 'superseded', closed_at = now() WHERE id = ${current.id}`)
        }
        const invite = await insertInvite(client, {
            name: null, email, source: 'bootstrap', invitedBy: null, previousInviteId: current?.id ?? null,
        })
        return { status: 'invited' as const, invite }
    })
    if (outcome.status !== 'invited') {
        if (outcome.status === 'email_in_use') {
            logger.warn('FIRST_ADMIN_EMAIL already belongs to an account; no account is promoted (D14)')
        }
        return outcome.status
    }
    const notice = await sendAdminInviteEmail(email, null, outcome.invite.token)
    logger.info('First admin invite created from FIRST_ADMIN_EMAIL', { notice_status: notice })
    return 'invited'
}
