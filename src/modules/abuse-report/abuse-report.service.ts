import { PoolClient } from 'pg'
import { execute, sql } from '../../shared/db/drizzle'
import { withTransaction } from '../../shared/db/transaction'
import { AppError } from '../../shared/errors'
import { ADMIN_AUDIT_ACTIONS, ADMIN_AUDIT_TARGETS } from '../admin-audit/admin-audit.actions'
import { AdminAuditItem, listAdminAuditLog, recordAdminAction } from '../admin-audit/admin-audit.service'
import { applyUserSuspension, finishAccountStatusChange, NoticeStatus } from '../admin-users/admin-users.service'
import { Role } from '../auth/user.types'
import { AdminReportsListQuery, CreateReportInput, ReportCategory, ReportStatus } from './abuse-report.schemas'

export type ReportTargetType = 'booking' | 'account'
type PartyRole = 'customer' | 'provider'

export type CreatedReport = { id: string, created_at: string }

/** Mensagem de confirmação a quem denunciou (AC-02): sem prazo prometido. */
export const REPORT_RECEIVED_MESSAGE = 'Recebemos sua denúncia. A equipe do Tio de Pet vai analisar o caso com cuidado.'

const iso = (value: Date | string | null | undefined): string | null =>
    value === null || value === undefined ? null : new Date(value).toISOString()

type BookingParties = { id: string, customer_id: string | null, provider_user_id: string | null }

const bookingParties = async (client: PoolClient, bookingId: string): Promise<BookingParties | null> => {
    const result = await execute<BookingParties>(client, sql`
        SELECT b.id, b.customer_id, pr.user_id AS provider_user_id
        FROM bookings b
        LEFT JOIN provider_services ps ON ps.id = b.provider_service_id
        LEFT JOIN providers pr ON pr.id = ps.provider_id
        WHERE b.id = ${bookingId}
    `)
    return result.rows[0] ?? null
}

/**
 * Quem pode ser denunciado (AC-01), definido no BACKEND.md do 067:
 * - pelo atendimento: só quem participou dele (tutor do pedido ou dono da oferta); a conta
 *   denunciada é a outra parte;
 * - pelo perfil público: qualquer conta de profissional, menos a própria.
 * Atendimento de que a pessoa não participou responde 404, sem revelar que existe.
 */
const resolveTarget = async (client: PoolClient, reporterId: string, input: CreateReportInput) => {
    if (input.booking_id) {
        const booking = await bookingParties(client, input.booking_id)
        const isCustomer = booking?.customer_id === reporterId
        const isProvider = booking?.provider_user_id === reporterId
        if (!booking || (!isCustomer && !isProvider)) throw new AppError('Atendimento não encontrado.', 404)
        const reportedUserId = isCustomer ? booking.provider_user_id : booking.customer_id
        if (!reportedUserId) throw new AppError('Não encontramos a outra parte deste atendimento.', 422)
        return { bookingId: booking.id, reportedUserId }
    }
    const provider = await execute<{ user_id: string | null, role: string | null }>(client, sql`
        SELECT p.user_id, u.role FROM providers p LEFT JOIN users u ON u.id = p.user_id WHERE p.id = ${input.provider_id!}
    `)
    const row = provider.rows[0]
    if (!row?.user_id || row.role !== Role.PROVIDER) throw new AppError('Profissional não encontrado.', 404)
    if (row.user_id === reporterId) throw new AppError('Você não pode denunciar a própria conta.', 422)
    return { bookingId: null, reportedUserId: row.user_id }
}

/** Nova denúncia com fotos, numa transação só. A pessoa denunciada não é avisada (AC-03). */
export const createReport = async (reporterId: string, reporterRole: string, input: CreateReportInput): Promise<CreatedReport> => {
    if (reporterRole !== Role.CUSTOMER && reporterRole !== Role.PROVIDER) {
        throw new AppError('Só tutores e profissionais podem enviar denúncias.', 403)
    }
    return withTransaction(async client => {
        const { bookingId, reportedUserId } = await resolveTarget(client, reporterId, input)
        const inserted = await execute<{ id: string, created_at: Date | string }>(client, sql`
            INSERT INTO abuse_reports (reporter_id, target_type, booking_id, reported_user_id, category, description)
            VALUES (${reporterId}, ${input.target_type}, ${bookingId}, ${reportedUserId}, ${input.category}, ${input.description})
            RETURNING id, created_at
        `)
        const report = inserted.rows[0]
        for (const [position, photo] of input.photos.entries()) {
            await execute(client, sql`
                INSERT INTO abuse_report_photos (report_id, position, mime_type, size_bytes, content)
                VALUES (${report.id}, ${position}, ${photo.mime_type}, ${photo.size}, ${Buffer.from(photo.base64, 'base64')})
            `)
        }
        return { id: report.id, created_at: iso(report.created_at)! }
    })
}

export type ReportParty = { id: string, name: string, role: PartyRole | 'admin' }

export type AdminReportListItem = {
    id: string
    category: ReportCategory
    status: ReportStatus
    target_type: ReportTargetType
    created_at: string
    decided_at: string | null
    photo_count: number
    reporter: ReportParty
    reported: ReportParty & { suspended_at: string | null }
    booking: { id: string, scheduled_at: string | null, service_name: string | null } | null
}

export type AdminReportPage = {
    items: AdminReportListItem[]
    page: number
    page_size: number
    total: number
    counts: Record<ReportStatus, number>
}

type ListRow = {
    id: string
    category: ReportCategory
    status: ReportStatus
    target_type: ReportTargetType
    created_at: Date | string
    decided_at: Date | string | null
    photo_count: number
    reporter_id: string
    reporter_name: string
    reporter_role: PartyRole
    reported_id: string
    reported_name: string
    reported_role: PartyRole
    reported_suspended_at: Date | string | null
    booking_id: string | null
    scheduled_at: Date | string | null
    service_name: string | null
}

const listColumns = sql`
    r.id, r.category, r.status, r.target_type, r.created_at, r.decided_at,
    (SELECT count(*)::int FROM abuse_report_photos ph WHERE ph.report_id = r.id) AS photo_count,
    ru.id AS reporter_id, ru.name AS reporter_name, ru.role AS reporter_role,
    tu.id AS reported_id, tu.name AS reported_name, tu.role AS reported_role, tu.suspended_at AS reported_suspended_at,
    b.id AS booking_id, b.scheduled_at, s.name AS service_name
`

const listJoins = sql`
    JOIN users ru ON ru.id = r.reporter_id
    JOIN users tu ON tu.id = r.reported_user_id
    LEFT JOIN bookings b ON b.id = r.booking_id
    LEFT JOIN provider_services ps ON ps.id = b.provider_service_id
    LEFT JOIN services s ON s.id = ps.service_id
`

const toListItem = (row: ListRow): AdminReportListItem => ({
    id: row.id,
    category: row.category,
    status: row.status,
    target_type: row.target_type,
    created_at: iso(row.created_at)!,
    decided_at: iso(row.decided_at),
    photo_count: row.photo_count,
    reporter: { id: row.reporter_id, name: row.reporter_name, role: row.reporter_role },
    reported: { id: row.reported_id, name: row.reported_name, role: row.reported_role, suspended_at: iso(row.reported_suspended_at) },
    booking: row.booking_id ? { id: row.booking_id, scheduled_at: iso(row.scheduled_at), service_name: row.service_name } : null,
})

/**
 * Fila da equipe (AC-04). Abertas: maus-tratos no topo e, dentro de cada grupo, a mais antiga
 * primeiro (quem espera há mais tempo). Arquivadas e concluídas: a decisão mais recente primeiro.
 */
export const listAdminReports = async (query: AdminReportsListQuery): Promise<AdminReportPage> => {
    const { status, page, page_size: pageSize } = query
    const order = status === 'open'
        ? sql`(r.category = 'mistreatment') DESC, r.created_at ASC, r.id`
        : sql`r.decided_at DESC, r.id`
    // 072: busca e categoria valem para a lista, o total e a contagem de cada situação (abas).
    // `%` e `_` digitados são texto, não curinga do ILIKE.
    const search = query.q ? `%${query.q.replace(/[\\%_]/g, '\\$&')}%` : null
    const filters = sql`
        (${search}::text IS NULL OR ru.name ILIKE ${search} OR tu.name ILIKE ${search})
        AND (${query.category ?? null}::text IS NULL OR r.category = ${query.category ?? null})
    `
    const [rows, counts] = await Promise.all([
        execute<ListRow>(undefined, sql`
            SELECT ${listColumns}
            FROM abuse_reports r ${listJoins}
            WHERE r.status = ${status} AND ${filters}
            ORDER BY ${order}
            LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
        `),
        execute<{ status: ReportStatus, total: number }>(undefined, sql`
            SELECT r.status, count(*)::int AS total
            FROM abuse_reports r
            JOIN users ru ON ru.id = r.reporter_id
            JOIN users tu ON tu.id = r.reported_user_id
            WHERE ${filters}
            GROUP BY r.status
        `),
    ])
    const byStatus: Record<ReportStatus, number> = { open: 0, archived: 0, concluded: 0 }
    for (const row of counts.rows) byStatus[row.status] = row.total
    return { items: rows.rows.map(toListItem), page, page_size: pageSize, total: byStatus[status], counts: byStatus }
}

export type AdminReportDetail = AdminReportListItem & {
    description: string
    decision: { status: ReportStatus, reason: string, decided_at: string, decided_by_name: string | null } | null
    photos: { id: string, position: number, mime_type: string, size_bytes: number }[]
    reporter: ReportParty & { email: string }
    reported: ReportParty & {
        email: string
        suspended_at: string | null
        suspension_reason: string | null
        reports_against: number
    }
    booking: {
        id: string
        scheduled_at: string | null
        service_name: string | null
        status: string | null
        customer_name: string | null
        provider_name: string | null
        pet_name: string | null
    } | null
    history: AdminAuditItem[]
}

type DetailRow = ListRow & {
    description: string
    decision_reason: string | null
    decided_by_name: string | null
    reporter_email: string
    reported_email: string
    reported_suspension_reason: string | null
    reports_against: number
    booking_status: string | null
    customer_name: string | null
    provider_name: string | null
    pet_name: string | null
}

/** Detalhe (AC-05): texto, fotos, alvo, quem denunciou e o histórico de decisões no rastro. */
export const getAdminReportDetail = async (reportId: string): Promise<AdminReportDetail> => {
    const result = await execute<DetailRow>(undefined, sql`
        SELECT ${listColumns},
            r.description, r.decision_reason, du.name AS decided_by_name,
            ru.email AS reporter_email, tu.email AS reported_email, tu.suspension_reason AS reported_suspension_reason,
            (SELECT count(*)::int FROM abuse_reports o WHERE o.reported_user_id = r.reported_user_id) AS reports_against,
            b.booking_status::text AS booking_status, cu.name AS customer_name, pu.name AS provider_name, pt.name AS pet_name
        FROM abuse_reports r ${listJoins}
        LEFT JOIN users du ON du.id = r.decided_by
        LEFT JOIN users cu ON cu.id = b.customer_id
        LEFT JOIN providers pr ON pr.id = ps.provider_id
        LEFT JOIN users pu ON pu.id = pr.user_id
        LEFT JOIN pets pt ON pt.id = b.pet_id
        WHERE r.id = ${reportId}
    `)
    const row = result.rows[0]
    if (!row) throw new AppError('Denúncia não encontrada.', 404)
    const [photos, history] = await Promise.all([
        execute<{ id: string, position: number, mime_type: string, size_bytes: number }>(undefined, sql`
            SELECT id, position, mime_type, size_bytes FROM abuse_report_photos WHERE report_id = ${reportId} ORDER BY position
        `),
        listAdminAuditLog({ target_type: ADMIN_AUDIT_TARGETS.ABUSE_REPORT, target_id: reportId, page: 1, page_size: 50 }),
    ])
    const base = toListItem(row)
    return {
        ...base,
        description: row.description,
        decision: row.status === 'open' ? null : {
            status: row.status,
            reason: row.decision_reason ?? '',
            decided_at: iso(row.decided_at)!,
            decided_by_name: row.decided_by_name,
        },
        photos: photos.rows,
        reporter: { ...base.reporter, email: row.reporter_email },
        reported: {
            ...base.reported,
            email: row.reported_email,
            suspension_reason: row.reported_suspension_reason,
            reports_against: row.reports_against,
        },
        booking: base.booking ? {
            ...base.booking,
            status: row.booking_status,
            customer_name: row.customer_name,
            provider_name: row.provider_name,
            pet_name: row.pet_name,
        } : null,
        history: history.items,
    }
}

/** Foto da denúncia, só para a equipe. */
export const readReportPhoto = async (reportId: string, photoId: string): Promise<{ mimeType: string, content: Buffer }> => {
    const result = await execute<{ mime_type: string, content: Buffer }>(undefined, sql`
        SELECT mime_type, content FROM abuse_report_photos WHERE id = ${photoId} AND report_id = ${reportId}
    `)
    const photo = result.rows[0]
    if (!photo) throw new AppError('Foto não encontrada.', 404)
    return { mimeType: photo.mime_type, content: photo.content }
}

type LockedReport = { id: string, status: ReportStatus, category: ReportCategory, reported_user_id: string }

const lockReport = async (client: PoolClient, reportId: string): Promise<LockedReport> => {
    const result = await execute<LockedReport>(client, sql`
        SELECT id, status, category, reported_user_id FROM abuse_reports WHERE id = ${reportId} FOR UPDATE
    `)
    const report = result.rows[0]
    if (!report) throw new AppError('Denúncia não encontrada.', 404)
    return report
}

/** Arquivar ou concluir com motivo (AC-05), gravando no rastro na mesma transação (AC-07). */
export const decideReport = async (adminId: string, reportId: string, status: 'archived' | 'concluded', reason: string): Promise<void> => {
    const motive = reason.trim()
    if (!motive) throw new AppError('Informe o motivo.', 400)
    await withTransaction(async client => {
        const report = await lockReport(client, reportId)
        if (report.status !== 'open') throw new AppError('Esta denúncia já foi tratada.', 409)
        await execute(client, sql`
            UPDATE abuse_reports
            SET status = ${status}, decision_reason = ${motive}, decided_by = ${adminId}, decided_at = now()
            WHERE id = ${reportId}
        `)
        await recordAdminAction(client, {
            actorId: adminId,
            action: status === 'archived' ? ADMIN_AUDIT_ACTIONS.REPORT_ARCHIVE : ADMIN_AUDIT_ACTIONS.REPORT_CONCLUDE,
            targetType: ADMIN_AUDIT_TARGETS.ABUSE_REPORT,
            targetId: reportId,
            reason: motive,
            changes: { status: { from: 'open', to: status }, category: report.category, reported_user_id: report.reported_user_id },
        })
    })
}

/**
 * Suspensão cautelar da conta denunciada (AC-05): decisão da equipe, nunca automática. Usa a
 * regra do 065 (`applyUserSuspension`, que grava `user.account.suspend` com `report_id`) e grava
 * também `report.abuse.suspend_account` no alvo da denúncia. A denúncia continua aberta até ser
 * arquivada ou concluída. E-mail e cache ficam para depois do commit.
 */
export const suspendReportedAccount = async (adminId: string, reportId: string, reason: string): Promise<NoticeStatus> => {
    const change = await withTransaction(async client => {
        const report = await lockReport(client, reportId)
        if (report.status !== 'open') throw new AppError('Só denúncias abertas permitem suspensão cautelar.', 409)
        const suspension = await applyUserSuspension(client, adminId, report.reported_user_id, reason, { source: 'report', reportId })
        await recordAdminAction(client, {
            actorId: adminId,
            action: ADMIN_AUDIT_ACTIONS.REPORT_SUSPEND_ACCOUNT,
            targetType: ADMIN_AUDIT_TARGETS.ABUSE_REPORT,
            targetId: reportId,
            reason: suspension.reason,
            changes: { reported_user_id: report.reported_user_id, suspended: { from: false, to: true }, category: report.category },
        })
        return suspension
    })
    return finishAccountStatusChange(change)
}
