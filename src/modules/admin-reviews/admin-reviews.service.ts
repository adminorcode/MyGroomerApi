import { PoolClient } from 'pg'
import { logger } from '../../config/logger.config'
import { execute, sql } from '../../shared/db/drizzle'
import { withTransaction } from '../../shared/db/transaction'
import { AppError } from '../../shared/errors'
import { ADMIN_AUDIT_ACTIONS, ADMIN_AUDIT_TARGETS } from '../admin-audit/admin-audit.actions'
import { recordAdminAction } from '../admin-audit/admin-audit.service'
import { reviews } from '../review/review.table'
import { sendReviewHiddenEmail } from './admin-reviews.emails'
import { AdminReviewsListQuery, HIDE_REASON_LABEL, HideReason, HideReviewInput } from './admin-reviews.schemas'

export type NoticeStatus = 'sent' | 'logged' | 'failed'

export type AdminReviewItem = {
    id: string
    booking_id: string | null
    rating: number
    comment: string | null
    created_at: string
    author: { id: string, name: string, email: string } | null
    provider: { user_id: string, provider_id: string | null, name: string } | null
    status: 'visible' | 'hidden'
    hidden: { at: string, reason: HideReason, reason_label: string, note: string | null, by_name: string | null } | null
    restored: { at: string, reason: string, by_name: string | null } | null
    notice: { status: NoticeStatus, recorded_at: string } | null
}

export type AdminReviewPage = { items: AdminReviewItem[], page: number, page_size: number, total: number }

type ReviewRow = {
    id: string
    booking_id: string | null
    rating: number
    comment: string | null
    created_at: Date | string
    author_id: string | null
    author_name: string | null
    author_email: string | null
    provider_user_id: string | null
    provider_id: string | null
    provider_name: string | null
    hidden_at: Date | string | null
    hidden_reason: HideReason | null
    hidden_note: string | null
    hidden_by_name: string | null
    restored_at: Date | string | null
    restore_reason: string | null
    restored_by_name: string | null
    moderation_notice_status: NoticeStatus | null
    moderation_notice_recorded_at: Date | string | null
}

const iso = (value: Date | string) => new Date(value).toISOString()

const toItem = (row: ReviewRow): AdminReviewItem => ({
    id: row.id,
    booking_id: row.booking_id,
    rating: Number(row.rating),
    comment: row.comment?.trim() ? row.comment : null,
    created_at: iso(row.created_at),
    author: row.author_id ? { id: row.author_id, name: row.author_name ?? 'Conta removida', email: row.author_email ?? '' } : null,
    provider: row.provider_user_id
        ? { user_id: row.provider_user_id, provider_id: row.provider_id, name: row.provider_name ?? 'Conta removida' }
        : null,
    status: row.hidden_at ? 'hidden' : 'visible',
    hidden: row.hidden_at && row.hidden_reason
        ? {
            at: iso(row.hidden_at),
            reason: row.hidden_reason,
            reason_label: HIDE_REASON_LABEL[row.hidden_reason],
            note: row.hidden_note,
            by_name: row.hidden_by_name,
        }
        : null,
    restored: row.restored_at && row.restore_reason
        ? { at: iso(row.restored_at), reason: row.restore_reason, by_name: row.restored_by_name }
        : null,
    notice: row.moderation_notice_status && row.moderation_notice_recorded_at
        ? { status: row.moderation_notice_status, recorded_at: iso(row.moderation_notice_recorded_at) }
        : null,
})

const selectColumns = sql`
    r.id, r.booking_id, r.rating, r.comment, r.created_at,
    author.id AS author_id, author.name AS author_name, author.email AS author_email,
    r.provider_user_id, p.id AS provider_id, pro.name AS provider_name,
    r.hidden_at, r.hidden_reason, r.hidden_note, hider.name AS hidden_by_name,
    r.restored_at, r.restore_reason, restorer.name AS restored_by_name,
    r.moderation_notice_status, r.moderation_notice_recorded_at
`

const joins = sql`
    LEFT JOIN users author ON author.id = r.customer_id
    LEFT JOIN users pro ON pro.id = r.provider_user_id
    LEFT JOIN providers p ON p.user_id = r.provider_user_id
    LEFT JOIN users hider ON hider.id = r.hidden_by
    LEFT JOIN users restorer ON restorer.id = r.restored_by
`

// Escapa os curingas do ILIKE (o escape padrão do Postgres é a barra invertida).
const likePattern = (value: string) => `%${value.replace(/[\\%_]/g, match => `\\${match}`)}%`

/** Lista da seção Avaliações (AC-01, AC-07), mais recente primeiro. Só leitura. */
export const listAdminReviews = async (query: AdminReviewsListQuery): Promise<AdminReviewPage> => {
    const { page, page_size: pageSize } = query
    const pattern = query.provider ? likePattern(query.provider) : null
    const filter = sql`
        WHERE (${query.rating ?? null}::int IS NULL OR r.rating = ${query.rating ?? null}::int)
          AND (${query.provider_user_id ?? null}::uuid IS NULL OR r.provider_user_id = ${query.provider_user_id ?? null}::uuid)
          AND (${pattern}::text IS NULL OR pro.name ILIKE ${pattern} OR pro.email ILIKE ${pattern})
          AND (
              ${query.status ?? null}::text IS NULL
              OR (${query.status ?? null}::text = 'hidden' AND r.hidden_at IS NOT NULL)
              OR (${query.status ?? null}::text = 'visible' AND r.hidden_at IS NULL)
          )
    `
    const total = await execute<{ total: number }>(undefined, sql`
        SELECT count(*)::int AS total
        FROM ${reviews} r
        LEFT JOIN users pro ON pro.id = r.provider_user_id
        ${filter}
    `)
    const rows = await execute<ReviewRow>(undefined, sql`
        SELECT ${selectColumns}
        FROM ${reviews} r
        ${joins}
        ${filter}
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
    `)
    return { items: rows.rows.map(toItem), page, page_size: pageSize, total: total.rows[0]?.total ?? 0 }
}

export const getAdminReview = async (reviewId: string): Promise<AdminReviewItem> => {
    const result = await execute<ReviewRow>(undefined, sql`
        SELECT ${selectColumns} FROM ${reviews} r ${joins} WHERE r.id = ${reviewId}
    `)
    const row = result.rows[0]
    if (!row) throw new AppError('Avaliação não encontrada.', 404)
    return toItem(row)
}

type LockedReview = {
    id: string
    rating: number
    customer_id: string | null
    provider_user_id: string | null
    hidden_at: Date | string | null
    hidden_reason: HideReason | null
}

const lockReview = async (client: PoolClient, reviewId: string): Promise<LockedReview> => {
    const result = await execute<LockedReview>(client, sql`
        SELECT id, rating, customer_id, provider_user_id, hidden_at, hidden_reason
        FROM ${reviews} WHERE id = ${reviewId} FOR UPDATE
    `)
    const review = result.rows[0]
    if (!review) throw new AppError('Avaliação não encontrada.', 404)
    return review
}

type HiddenChange = { reviewId: string, reason: HideReason, authorId: string | null, providerUserId: string | null }

/**
 * Oculta a avaliação inteira (AC-03, D06) e grava no rastro na mesma transação (AC-07).
 * Só a situação muda: nota e texto ficam como o autor escreveu (AC-02).
 */
export const applyReviewHide = async (client: PoolClient, adminId: string, reviewId: string, input: HideReviewInput): Promise<HiddenChange> => {
    const review = await lockReview(client, reviewId)
    if (review.hidden_at) throw new AppError('Esta avaliação já está oculta.', 409)
    const note = input.note?.trim() || null
    await execute(client, sql`
        UPDATE ${reviews}
        SET hidden_at = now(), hidden_reason = ${input.reason}, hidden_note = ${note}, hidden_by = ${adminId},
            moderation_notice_status = NULL, moderation_notice_recorded_at = NULL
        WHERE id = ${reviewId}
    `)
    await recordAdminAction(client, {
        actorId: adminId,
        action: ADMIN_AUDIT_ACTIONS.REVIEW_HIDE,
        targetType: ADMIN_AUDIT_TARGETS.REVIEW,
        targetId: reviewId,
        reason: HIDE_REASON_LABEL[input.reason],
        changes: {
            hidden: { from: false, to: true },
            reason_code: input.reason,
            ...(note ? { note } : {}),
            rating: Number(review.rating),
            provider_user_id: review.provider_user_id,
        },
    })
    return { reviewId, reason: input.reason, authorId: review.customer_id, providerUserId: review.provider_user_id }
}

/** Restaura (AC-06): motivo obrigatório; a avaliação volta ao perfil e à média. Grava no rastro. */
export const applyReviewRestore = async (client: PoolClient, adminId: string, reviewId: string, reason: string) => {
    const motive = reason.trim()
    if (!motive) throw new AppError('Informe o motivo.', 400)
    const review = await lockReview(client, reviewId)
    if (!review.hidden_at) throw new AppError('Esta avaliação não está oculta.', 409)
    await execute(client, sql`
        UPDATE ${reviews}
        SET hidden_at = NULL, hidden_reason = NULL, hidden_note = NULL, hidden_by = NULL,
            restored_at = now(), restore_reason = ${motive}, restored_by = ${adminId}
        WHERE id = ${reviewId}
    `)
    await recordAdminAction(client, {
        actorId: adminId,
        action: ADMIN_AUDIT_ACTIONS.REVIEW_RESTORE,
        targetType: ADMIN_AUDIT_TARGETS.REVIEW,
        targetId: reviewId,
        reason: motive,
        changes: {
            hidden: { from: true, to: false },
            previous_reason_code: review.hidden_reason,
            rating: Number(review.rating),
            provider_user_id: review.provider_user_id,
        },
    })
}

/**
 * Aviso ao autor depois do commit (AC-05). No modo local fica `logged`, sem envio. Falha no
 * e-mail não desfaz a ocultação: fica `failed` na avaliação e no log.
 * Cache: a média e a contagem não ficam em cache (perfil e busca leem do banco a cada pedido);
 * o cache `services:<id>:providers` não leva nota. Nada a invalidar.
 */
const notifyAuthor = async (change: HiddenChange): Promise<NoticeStatus> => {
    let status: NoticeStatus
    try {
        const people = await execute<{ author_email: string | null, author_name: string | null, provider_name: string | null }>(undefined, sql`
            SELECT author.email AS author_email, author.name AS author_name, pro.name AS provider_name
            FROM ${reviews} r
            LEFT JOIN users author ON author.id = r.customer_id
            LEFT JOIN users pro ON pro.id = r.provider_user_id
            WHERE r.id = ${change.reviewId}
        `)
        const row = people.rows[0]
        if (!row?.author_email) throw new Error('review author without e-mail')
        status = await sendReviewHiddenEmail(row.author_email, row.author_name ?? '', row.provider_name ?? 'o profissional', change.reason)
    } catch (error) {
        status = 'failed'
        logger.error('review hidden notice failed', { review_id: change.reviewId, error })
    }
    if (status === 'logged') {
        logger.info('review hidden notice recorded without sending (local mode)', { review_id: change.reviewId, reason: change.reason })
    }
    await execute(undefined, sql`
        UPDATE ${reviews} SET moderation_notice_status = ${status}, moderation_notice_recorded_at = now()
        WHERE id = ${change.reviewId}
    `)
    return status
}

export const hideReview = async (adminId: string, reviewId: string, input: HideReviewInput) => {
    const change = await withTransaction(client => applyReviewHide(client, adminId, reviewId, input))
    const noticeStatus = await notifyAuthor(change)
    return { notice_status: noticeStatus, review: await getAdminReview(reviewId) }
}

export const restoreReview = async (adminId: string, reviewId: string, reason: string) => {
    await withTransaction(client => applyReviewRestore(client, adminId, reviewId, reason))
    return { review: await getAdminReview(reviewId) }
}
