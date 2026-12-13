import { z } from 'zod'

export const ADMIN_REVIEWS_PAGE_SIZE_DEFAULT = 20
export const ADMIN_REVIEWS_PAGE_SIZE_MAX = 50
export const ADMIN_REVIEWS_PROVIDER_QUERY_MAX = 120
export const REVIEW_NOTE_MAX = 500
export const RESTORE_REASON_MIN = 5
export const RESTORE_REASON_MAX = 500

/** Motivos de ocultar (D06): ofensa, dado pessoal e conteúdo sem relação com o atendimento. */
export const HIDE_REASONS = ['offensive', 'personal_data', 'unrelated'] as const
export type HideReason = typeof HIDE_REASONS[number]

export const HIDE_REASON_LABEL: Record<HideReason, string> = {
    offensive: 'Ofensa',
    personal_data: 'Dado pessoal',
    unrelated: 'Conteúdo sem relação com o atendimento',
}

/** Lista da seção Avaliações (066, AC-01): filtro por nota, por profissional e por situação. */
export const adminReviewsListQuerySchema = z.object({
    rating: z.coerce.number({ error: 'Nota inválida.' }).int('Nota inválida.').min(1, 'Nota inválida.').max(5, 'Nota inválida.').optional(),
    provider_user_id: z.uuid('Profissional inválido.').optional(),
    provider: z.string().trim().max(ADMIN_REVIEWS_PROVIDER_QUERY_MAX, `A busca vai até ${ADMIN_REVIEWS_PROVIDER_QUERY_MAX} caracteres.`).optional()
        .transform(value => (value ? value : undefined)),
    status: z.enum(['visible', 'hidden'], { error: 'Situação inválida.' }).optional(),
    page: z.coerce.number({ error: 'Página inválida.' }).int('Página inválida.').min(1, 'Página inválida.').default(1),
    page_size: z.coerce.number({ error: 'Tamanho de página inválido.' })
        .int('Tamanho de página inválido.')
        .min(1, 'Tamanho de página inválido.')
        .max(ADMIN_REVIEWS_PAGE_SIZE_MAX, `O tamanho de página vai até ${ADMIN_REVIEWS_PAGE_SIZE_MAX}.`)
        .default(ADMIN_REVIEWS_PAGE_SIZE_DEFAULT),
}).strict()

export const adminReviewParamsSchema = z.object({
    reviewId: z.uuid('Avaliação inválida.'),
}).strict()

/**
 * Ocultar (AC-03): motivo entre os três de D06 e nota livre opcional (interna: fica na lista do
 * admin e no rastro, não vai ao autor). Sem campos de nota ou texto: nada aqui edita a avaliação (AC-02).
 */
export const hideReviewSchema = z.object({
    reason: z.enum(HIDE_REASONS, { error: 'Escolha o motivo: ofensa, dado pessoal ou conteúdo sem relação com o atendimento.' }),
    note: z.string().trim().max(REVIEW_NOTE_MAX, `A observação deve ter no máximo ${REVIEW_NOTE_MAX} caracteres.`).optional()
        .transform(value => (value ? value : undefined)),
}).strict()

/** Restaurar (AC-06): motivo obrigatório, texto livre. */
export const restoreReviewSchema = z.object({
    reason: z.string({ error: 'Informe o motivo.' })
        .trim()
        .min(RESTORE_REASON_MIN, `Descreva o motivo com pelo menos ${RESTORE_REASON_MIN} caracteres.`)
        .max(RESTORE_REASON_MAX, `O motivo deve ter no máximo ${RESTORE_REASON_MAX} caracteres.`),
}).strict()

export type AdminReviewsListQuery = z.infer<typeof adminReviewsListQuerySchema>
export type HideReviewInput = z.infer<typeof hideReviewSchema>
