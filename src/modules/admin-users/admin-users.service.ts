import { PoolClient } from 'pg'
import { CACHE_KEYS } from '../../constants'
import { logger } from '../../config/logger.config'
import { deleteCache } from '../../shared/cache/cache'
import { execute, sql } from '../../shared/db/drizzle'
import { withTransaction } from '../../shared/db/transaction'
import { AppError } from '../../shared/errors'
import { users } from '../auth/user.table'
import { ADMIN_AUDIT_ACTIONS, ADMIN_AUDIT_TARGETS } from '../admin-audit/admin-audit.actions'
import { AdminAuditItem, listAdminAuditLog, recordAdminAction } from '../admin-audit/admin-audit.service'
import { providerServices } from '../provider/provider.table'
import { AccountNoticeKind, sendAccountStatusEmail } from './admin-users.emails'
import { AdminUsersListQuery, UpdateAdminUserInput } from './admin-users.schemas'

export type AdminUserRole = 'customer' | 'provider'
export type VerificationStatus = 'not_submitted' | 'pending' | 'approved' | 'changes_requested'
export type NoticeStatus = 'sent' | 'logged' | 'failed'

/** Atendimentos que ainda não terminaram: ficam como estão na suspensão (D05, AC-04). */
export const OPEN_BOOKING_STATUSES = ['pending_payment', 'pending_confirmation', 'confirmed', 'en_route', 'in_progress'] as const

export type AdminUserListItem = {
    id: string
    name: string
    email: string
    role: AdminUserRole
    created_at: string
    suspended_at: string | null
    provider: { id: string, is_verified: boolean, verification_status: VerificationStatus } | null
}

export type AdminUserPage = { items: AdminUserListItem[], page: number, page_size: number, total: number }

export type RoutineDay = {
    weekday: number
    start_minute: number
    end_minute: number
    break_start_minute: number | null
    break_end_minute: number | null
}

export type AdminUserDetail = {
    id: string
    name: string
    email: string
    phone_number: string | null
    address: string | null
    role: AdminUserRole
    created_at: string
    email_verified_at: string | null
    suspension: {
        suspended_at: string
        reason: string
        suspended_by: string | null
        suspended_by_name: string | null
    } | null
    last_notice: { status: NoticeStatus, recorded_at: string } | null
    pets: { id: string, name: string, species: string, breed: string, size: string | null, age_years: number }[] | null
    provider: {
        id: string
        is_verified: boolean
        verification_status: VerificationStatus
        professional_types: string[]
        services: { id: string, name: string, price: number | null, is_active: boolean }[]
        area: { base_address: string | null, radius_enabled: boolean, radius_km: number | null }
        routine: RoutineDay[]
    } | null
    booking_counts: Record<string, number>
    open_bookings: {
        id: string
        status: string
        scheduled_at: string | null
        service_name: string | null
        counterpart_name: string | null
        pet_name: string | null
    }[]
    history: AdminAuditItem[]
}

const iso = (value: Date | string | null | undefined): string | null =>
    value === null || value === undefined ? null : new Date(value).toISOString()

const escapeLike = (value: string) => value.replace(/[\\%_]/g, '\\$&')

/** Mesma regra da situação mostrada ao profissional (058): pedido aberto, selo, devolução, nada. */
const verificationStatusOf = (isVerified: boolean, latest: string | null): VerificationStatus => {
    if (latest === 'pending') return 'pending'
    if (isVerified) return 'approved'
    if (latest === 'changes_requested') return 'changes_requested'
    return 'not_submitted'
}

type ListRow = {
    id: string
    name: string
    email: string
    role: AdminUserRole
    created_at: Date | string
    suspended_at: Date | string | null
    provider_id: string | null
    is_verified: boolean | null
    latest_status: string | null
}

const latestRequestJoin = sql`
    LEFT JOIN LATERAL (
        SELECT r.status FROM provider_verification_requests r
        WHERE r.provider_id = p.id
        ORDER BY r.submitted_at DESC, r.id DESC
        LIMIT 1
    ) lr ON true
`

/** Busca por nome ou e-mail (AC-01). Sem `q`, lista as contas mais recentes. Admin fica fora. */
export const listAdminUsers = async (query: AdminUsersListQuery): Promise<AdminUserPage> => {
    const { page, page_size: pageSize } = query
    const pattern = query.q ? `%${escapeLike(query.q)}%` : null
    const filter = sql`
        WHERE u.role IN ('customer', 'provider')
          AND (${pattern}::text IS NULL OR u.name ILIKE ${pattern} OR u.email ILIKE ${pattern})
          AND (${query.role ?? null}::text IS NULL OR u.role::text = ${query.role ?? null})
          AND (
            ${query.status ?? null}::text IS NULL
            OR (${query.status ?? null} = 'suspended' AND u.suspended_at IS NOT NULL)
            OR (${query.status ?? null} = 'active' AND u.suspended_at IS NULL)
          )
    `
    const total = await execute<{ total: number }>(undefined, sql`
        SELECT count(*)::int AS total FROM ${users} u ${filter}
    `)
    const rows = await execute<ListRow>(undefined, sql`
        SELECT u.id, u.name, u.email, u.role, u.created_at, u.suspended_at,
            p.id AS provider_id, p.is_verified, lr.status AS latest_status
        FROM ${users} u
        LEFT JOIN providers p ON p.user_id = u.id
        ${latestRequestJoin}
        ${filter}
        ORDER BY u.created_at DESC NULLS LAST, u.id
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
    `)
    return {
        items: rows.rows.map(row => ({
            id: row.id,
            name: row.name,
            email: row.email,
            role: row.role,
            created_at: iso(row.created_at)!,
            suspended_at: iso(row.suspended_at),
            provider: row.role === 'provider' && row.provider_id
                ? {
                    id: row.provider_id,
                    is_verified: row.is_verified === true,
                    verification_status: verificationStatusOf(row.is_verified === true, row.latest_status),
                }
                : null,
        })),
        page,
        page_size: pageSize,
        total: total.rows[0]?.total ?? 0,
    }
}

type UserRow = {
    id: string
    name: string
    email: string
    phone_number: string | null
    address: string | null
    role: AdminUserRole | 'admin'
    created_at: Date | string
    email_verified_at: Date | string | null
    suspended_at: Date | string | null
    suspension_reason: string | null
    suspended_by: string | null
    suspended_by_name: string | null
    account_notice_status: NoticeStatus | null
    account_notice_recorded_at: Date | string | null
}

const readUserRow = async (userId: string): Promise<UserRow | null> => {
    const result = await execute<UserRow>(undefined, sql`
        SELECT u.id, u.name, u.email, u.phone_number, u.address, u.role, u.created_at, u.email_verified_at,
            u.suspended_at, u.suspension_reason, u.suspended_by, s.name AS suspended_by_name,
            u.account_notice_status, u.account_notice_recorded_at
        FROM ${users} u
        LEFT JOIN ${users} s ON s.id = u.suspended_by
        WHERE u.id = ${userId}
    `)
    return result.rows[0] ?? null
}

/** Para o profissional, os atendimentos vêm das ofertas dele; para o tutor, dos pedidos que fez. */
const bookingScope = (row: { id: string, role: string }, providerId: string | null) => (row.role === 'provider'
    ? sql`ps.provider_id = ${providerId}::uuid`
    : sql`b.customer_id = ${row.id}`)

/** Detalhe da conta (AC-02, AC-04, AC-07). Conta de admin não faz parte da seção: 404. */
export const getAdminUserDetail = async (userId: string): Promise<AdminUserDetail> => {
    const row = await readUserRow(userId)
    if (!row || row.role === 'admin') throw new AppError('Conta não encontrada.', 404)

    let provider: AdminUserDetail['provider'] = null
    let providerId: string | null = null
    let pets: AdminUserDetail['pets'] = null

    if (row.role === 'provider') {
        const found = await execute<{ id: string, is_verified: boolean | null, base_address: string | null, radius_enabled: boolean, radius_km: string | null, latest_status: string | null }>(undefined, sql`
            SELECT p.id, p.is_verified, p.base_address, p.radius_enabled, p.radius_km, lr.status AS latest_status
            FROM providers p
            ${latestRequestJoin}
            WHERE p.user_id = ${userId}
        `)
        const p = found.rows[0]
        if (p) {
            providerId = p.id
            const [types, services, routine] = await Promise.all([
                execute<{ name: string }>(undefined, sql`
                    SELECT t.name FROM provider_professional_types ppt
                    INNER JOIN professional_types t ON t.id = ppt.professional_type_id
                    WHERE ppt.provider_id = ${p.id}
                    ORDER BY lower(t.name), t.name
                `),
                execute<{ id: string, name: string | null, price: string | null, is_active: boolean }>(undefined, sql`
                    SELECT ps.id, COALESCE(NULLIF(btrim(ps.custom_name), ''), s.name) AS name,
                        COALESCE(ps.price, ps.price_small) AS price, ps.is_active
                    FROM ${providerServices} ps
                    LEFT JOIN services s ON s.id = ps.service_id
                    WHERE ps.provider_id = ${p.id}
                    ORDER BY ps.is_active DESC, lower(COALESCE(NULLIF(btrim(ps.custom_name), ''), s.name)), ps.id
                `),
                execute<RoutineDay>(undefined, sql`
                    SELECT weekday, start_minute, end_minute, break_start_minute, break_end_minute
                    FROM provider_weekdays WHERE provider_id = ${p.id}
                    ORDER BY weekday
                `),
            ])
            provider = {
                id: p.id,
                is_verified: p.is_verified === true,
                verification_status: verificationStatusOf(p.is_verified === true, p.latest_status),
                professional_types: types.rows.map(type => type.name),
                services: services.rows.map(service => ({
                    id: service.id,
                    name: service.name ?? 'Serviço sem nome',
                    price: service.price === null ? null : Number(service.price),
                    is_active: service.is_active,
                })),
                area: { base_address: p.base_address, radius_enabled: p.radius_enabled, radius_km: p.radius_km === null ? null : Number(p.radius_km) },
                routine: routine.rows,
            }
        }
    } else {
        const found = await execute<NonNullable<AdminUserDetail['pets']>[number]>(undefined, sql`
            SELECT id, name, species, breed, size, age_years FROM pets
            WHERE owner_id = ${userId}
            ORDER BY lower(name), id
        `)
        pets = found.rows
    }

    const hasBookings = row.role === 'customer' || providerId !== null
    const scope = bookingScope(row, providerId)
    const [counts, open, history] = await Promise.all([
        hasBookings
            ? execute<{ status: string, total: number }>(undefined, sql`
                SELECT b.booking_status::text AS status, count(*)::int AS total
                FROM bookings b
                LEFT JOIN ${providerServices} ps ON ps.id = b.provider_service_id
                WHERE ${scope} AND b.booking_status IS NOT NULL
                GROUP BY b.booking_status
            `)
            : Promise.resolve({ rows: [] as { status: string, total: number }[] }),
        hasBookings
            ? execute<{ id: string, status: string, scheduled_at: Date | string | null, service_name: string | null, counterpart_name: string | null, pet_name: string | null }>(undefined, sql`
                SELECT b.id, b.booking_status::text AS status, b.scheduled_at,
                    COALESCE(NULLIF(btrim(ps.custom_name), ''), s.name) AS service_name,
                    ${row.role === 'provider' ? sql`cu.name` : sql`pu.name`} AS counterpart_name,
                    pet.name AS pet_name
                FROM bookings b
                LEFT JOIN ${providerServices} ps ON ps.id = b.provider_service_id
                LEFT JOIN services s ON s.id = ps.service_id
                LEFT JOIN providers pr ON pr.id = ps.provider_id
                LEFT JOIN ${users} pu ON pu.id = pr.user_id
                LEFT JOIN ${users} cu ON cu.id = b.customer_id
                LEFT JOIN pets pet ON pet.id = b.pet_id
                WHERE ${scope}
                  AND b.booking_status::text IN (${sql.join(OPEN_BOOKING_STATUSES.map(status => sql`${status}`), sql`, `)})
                ORDER BY b.scheduled_at ASC NULLS LAST, b.id
                LIMIT 50
            `)
            : Promise.resolve({ rows: [] }),
        listAdminAuditLog({ target_type: ADMIN_AUDIT_TARGETS.USER, target_id: userId, page: 1, page_size: 50 }),
    ])

    return {
        id: row.id,
        name: row.name,
        email: row.email,
        phone_number: row.phone_number,
        address: row.address,
        role: row.role,
        created_at: iso(row.created_at)!,
        email_verified_at: iso(row.email_verified_at),
        suspension: row.suspended_at
            ? {
                suspended_at: iso(row.suspended_at)!,
                reason: row.suspension_reason ?? '',
                suspended_by: row.suspended_by,
                suspended_by_name: row.suspended_by_name,
            }
            : null,
        last_notice: row.account_notice_status && row.account_notice_recorded_at
            ? { status: row.account_notice_status, recorded_at: iso(row.account_notice_recorded_at)! }
            : null,
        pets,
        provider,
        booking_counts: Object.fromEntries(counts.rows.map(count => [count.status, count.total])),
        open_bookings: open.rows.map(booking => ({
            id: booking.id,
            status: booking.status,
            scheduled_at: iso(booking.scheduled_at),
            service_name: booking.service_name,
            counterpart_name: booking.counterpart_name,
            pet_name: booking.pet_name,
        })),
        history: history.items,
    }
}

/** De onde veio a suspensão: a seção Usuários (065) ou uma denúncia (067, suspensão cautelar). */
export type AccountStatusSource = { source?: 'admin_users' | 'report', reportId?: string }

/** Resultado da escrita, usado pelos efeitos depois do commit (`finishAccountStatusChange`). */
export type AccountStatusChange = {
    userId: string
    kind: AccountNoticeKind
    reason: string
    email: string
    name: string
    providerId: string | null
}

type LockedUser = { id: string, name: string, email: string, role: string, suspended_at: Date | string | null }

const lockUser = async (client: PoolClient, userId: string): Promise<LockedUser> => {
    const result = await execute<LockedUser>(client, sql`
        SELECT id, name, email, role, suspended_at FROM ${users} WHERE id = ${userId} FOR UPDATE
    `)
    const user = result.rows[0]
    if (!user) throw new AppError('Conta não encontrada.', 404)
    if (user.role === 'admin') throw new AppError('Contas de admin não podem ser suspensas nem reativadas por aqui.', 422)
    return user
}

const providerIdOf = async (client: PoolClient, userId: string): Promise<string | null> => {
    const result = await execute<{ id: string }>(client, sql`SELECT id FROM providers WHERE user_id = ${userId}`)
    return result.rows[0]?.id ?? null
}

const sourceChanges = (options: AccountStatusSource) => ({
    source: options.source ?? 'admin_users',
    ...(options.reportId ? { report_id: options.reportId } : {}),
})

/**
 * Suspende a conta dentro da transação recebida (065, D05) e grava no rastro do 069.
 * Não mexe nos pedidos abertos (AC-04). Efeitos externos (cache, e-mail) ficam para
 * `finishAccountStatusChange`, depois do commit. O 067 pode chamar esta função dentro da
 * transação da denúncia, com `{ source: 'report', reportId }`.
 */
export const applyUserSuspension = async (
    client: PoolClient,
    adminId: string,
    userId: string,
    reason: string,
    options: AccountStatusSource = {},
): Promise<AccountStatusChange> => {
    const motive = reason.trim()
    if (!motive) throw new AppError('Informe o motivo.', 400)
    if (adminId === userId) throw new AppError('Você não pode suspender a própria conta.', 422)
    const user = await lockUser(client, userId)
    if (user.suspended_at) throw new AppError('Esta conta já está suspensa.', 409)
    await execute(client, sql`
        UPDATE ${users}
        SET suspended_at = now(), suspension_reason = ${motive}, suspended_by = ${adminId}, updated_at = now()
        WHERE id = ${userId}
    `)
    await recordAdminAction(client, {
        actorId: adminId,
        action: ADMIN_AUDIT_ACTIONS.USER_SUSPEND,
        targetType: ADMIN_AUDIT_TARGETS.USER,
        targetId: userId,
        reason: motive,
        changes: { suspended: { from: false, to: true }, role: user.role, ...sourceChanges(options) },
    })
    return { userId, kind: 'suspended', reason: motive, email: user.email, name: user.name, providerId: await providerIdOf(client, userId) }
}

/** Reativa a conta dentro da transação recebida (AC-06) e grava no rastro. Motivo obrigatório (D05). */
export const applyUserReactivation = async (
    client: PoolClient,
    adminId: string,
    userId: string,
    reason: string,
    options: AccountStatusSource = {},
): Promise<AccountStatusChange> => {
    const motive = reason.trim()
    if (!motive) throw new AppError('Informe o motivo.', 400)
    const user = await lockUser(client, userId)
    if (!user.suspended_at) throw new AppError('Esta conta não está suspensa.', 409)
    await execute(client, sql`
        UPDATE ${users}
        SET suspended_at = NULL, suspension_reason = NULL, suspended_by = NULL, updated_at = now()
        WHERE id = ${userId}
    `)
    await recordAdminAction(client, {
        actorId: adminId,
        action: ADMIN_AUDIT_ACTIONS.USER_REACTIVATE,
        targetType: ADMIN_AUDIT_TARGETS.USER,
        targetId: userId,
        reason: motive,
        changes: { suspended: { from: true, to: false }, role: user.role, ...sourceChanges(options) },
    })
    return { userId, kind: 'reactivated', reason: motive, email: user.email, name: user.name, providerId: await providerIdOf(client, userId) }
}

/** Caches de busca do profissional (lista por serviço). A busca por cobertura não tem cache. */
const clearProviderSearchCache = async (providerId: string) => {
    const services = await execute<{ service_id: string }>(undefined, sql`
        SELECT ${providerServices.service_id} AS service_id FROM ${providerServices}
        WHERE ${providerServices.provider_id} = ${providerId} AND ${providerServices.service_id} IS NOT NULL
    `)
    await Promise.all(services.rows.map(row => deleteCache(CACHE_KEYS.SERVICE_PROVIDERS(row.service_id))))
}

/**
 * Efeitos depois do commit: invalida os caches de busca do profissional e envia o aviso por
 * e-mail (AC-05). No modo local o aviso fica `logged`, sem envio. Falha no e-mail não desfaz a
 * suspensão: fica `failed` na conta e no log.
 */
export const finishAccountStatusChange = async (change: AccountStatusChange): Promise<NoticeStatus> => {
    if (change.providerId) await clearProviderSearchCache(change.providerId)
    let status: NoticeStatus
    try {
        status = await sendAccountStatusEmail(change.email, change.name, change.kind, change.reason)
    } catch (error) {
        status = 'failed'
        logger.error('account status notice failed', { user_id: change.userId, kind: change.kind, error })
    }
    if (status === 'logged') {
        logger.info('account status notice recorded without sending (local mode)', { user_id: change.userId, kind: change.kind })
    }
    await execute(undefined, sql`
        UPDATE ${users} SET account_notice_status = ${status}, account_notice_recorded_at = now()
        WHERE id = ${change.userId}
    `)
    return status
}

/**
 * Função de serviço reutilizável (065; 067 para a suspensão cautelar a partir de uma denúncia):
 * transação com a escrita e o rastro, depois cache e e-mail.
 */
export const suspendUser = async (
    adminId: string,
    userId: string,
    reason: string,
    options: AccountStatusSource = {},
): Promise<AccountStatusChange & { notice_status: NoticeStatus }> => {
    const change = await withTransaction(client => applyUserSuspension(client, adminId, userId, reason, options))
    return { ...change, notice_status: await finishAccountStatusChange(change) }
}

export const reactivateUser = async (
    adminId: string,
    userId: string,
    reason: string,
    options: AccountStatusSource = {},
): Promise<AccountStatusChange & { notice_status: NoticeStatus }> => {
    const change = await withTransaction(client => applyUserReactivation(client, adminId, userId, reason, options))
    return { ...change, notice_status: await finishAccountStatusChange(change) }
}

type EditableUser = {
    id: string
    name: string
    email: string
    phone_number: string | null
    address: string | null
    role: string
}

const EDITABLE_FIELDS = ['name', 'email', 'phone_number', 'address', 'role'] as const
type EditableField = typeof EDITABLE_FIELDS[number]

/** Pedidos em aberto da conta, como tutor ou como profissional (bloqueiam a troca de papel). */
const countOpenBookings = async (client: PoolClient, userId: string): Promise<number> => {
    const result = await execute<{ total: number }>(client, sql`
        SELECT count(*)::int AS total
        FROM bookings b
        LEFT JOIN ${providerServices} ps ON ps.id = b.provider_service_id
        LEFT JOIN providers pr ON pr.id = ps.provider_id
        WHERE (b.customer_id = ${userId} OR pr.user_id = ${userId})
          AND b.booking_status::text IN (${sql.join(OPEN_BOOKING_STATUSES.map(status => sql`${status}`), sql`, `)})
    `)
    return result.rows[0]?.total ?? 0
}

export type AdminUserUpdate = { changed: EditableField[], providerId: string | null }

/**
 * Edita a conta dentro de uma transação (075) e grava o antes/depois no rastro do 069.
 * - E-mail único sem diferenciar maiúsculas (409).
 * - Tutor precisa de telefone, como no cadastro (422).
 * - Troca de papel só sem atendimentos em aberto (409). Profissional que vira tutor perde o
 *   selo de verificado, para não continuar na busca; tutor que vira profissional ganha o
 *   registro de profissional vazio e passa pela validação da equipe como qualquer cadastro.
 * A sessão aberta da conta com papel trocado é cortada pelo `authenticate` na requisição seguinte.
 */
export const applyUserUpdate = async (
    client: PoolClient,
    adminId: string,
    userId: string,
    input: UpdateAdminUserInput,
): Promise<AdminUserUpdate> => {
    const motive = input.reason.trim()
    const found = await execute<EditableUser>(client, sql`
        SELECT id, name, email, phone_number, address, role FROM ${users} WHERE id = ${userId} FOR UPDATE
    `)
    const user = found.rows[0]
    if (!user) throw new AppError('Conta não encontrada.', 404)
    if (user.role === 'admin') throw new AppError('Contas de admin não podem ser editadas por aqui.', 422)

    const next: EditableUser = { ...user }
    for (const field of EDITABLE_FIELDS) {
        const value = input[field]
        if (value !== undefined) (next as Record<EditableField, string | null>)[field] = value
    }
    const changed = EDITABLE_FIELDS.filter(field => next[field] !== user[field])
    let providerId = await providerIdOf(client, userId)
    if (changed.length === 0) return { changed, providerId }

    if (changed.includes('email')) {
        const taken = await execute<{ id: string }>(client, sql`
            SELECT id FROM ${users} WHERE lower(email) = lower(${next.email}) AND id <> ${userId} LIMIT 1
        `)
        if (taken.rows[0]) throw new AppError('Este e-mail já está em uso por outra conta.', 409)
    }
    if (next.role === 'customer' && !next.phone_number) {
        throw new AppError('Tutor precisa de um telefone de contato.', 422)
    }

    const extra: Record<string, unknown> = {}
    if (changed.includes('role')) {
        if (adminId === userId) throw new AppError('Você não pode trocar o próprio papel.', 422)
        const open = await countOpenBookings(client, userId)
        if (open > 0) {
            throw new AppError(`Esta conta tem ${open} atendimento(s) em aberto. Conclua ou cancele antes de trocar o papel.`, 409)
        }
        if (next.role === 'customer' && providerId) {
            await execute(client, sql`UPDATE providers SET is_verified = false, updated_at = now() WHERE id = ${providerId}`)
            extra.provider_unverified = true
        }
        if (next.role === 'provider' && !providerId) {
            const created = await execute<{ id: string }>(client, sql`INSERT INTO providers (user_id) VALUES (${userId}) RETURNING id`)
            providerId = created.rows[0]!.id
            extra.provider_created = true
        }
    }

    try {
        await execute(client, sql`
            UPDATE ${users}
            SET name = ${next.name}, email = ${next.email}, phone_number = ${next.phone_number},
                address = ${next.address}, role = ${next.role}, updated_at = now()
            WHERE id = ${userId}
        `)
    } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new AppError('Este e-mail já está em uso por outra conta.', 409)
        throw error
    }

    await recordAdminAction(client, {
        actorId: adminId,
        action: ADMIN_AUDIT_ACTIONS.USER_UPDATE,
        targetType: ADMIN_AUDIT_TARGETS.USER,
        targetId: userId,
        reason: motive,
        changes: {
            ...Object.fromEntries(changed.map(field => [field, { from: user[field], to: next[field] }])),
            ...extra,
            source: 'admin_users',
        },
    })
    return { changed, providerId }
}

/** Transação da edição; depois do commit, limpa os caches de busca se o profissional mudou. */
export const updateUser = async (adminId: string, userId: string, input: UpdateAdminUserInput): Promise<AdminUserUpdate> => {
    const update = await withTransaction(client => applyUserUpdate(client, adminId, userId, input))
    if (update.providerId && update.changed.length > 0) await clearProviderSearchCache(update.providerId)
    return update
}
