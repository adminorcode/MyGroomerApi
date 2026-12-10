import { z } from 'zod'
import { publicPhotoSchema } from '../provider/public-profile.schemas'

/** Categorias da D07. A ordem da fila põe `mistreatment` no topo. */
export const REPORT_CATEGORIES = ['mistreatment', 'safety', 'conduct', 'other'] as const
export const REPORT_STATUSES = ['open', 'archived', 'concluded'] as const
export const REPORT_DESCRIPTION_MIN = 10
export const REPORT_DESCRIPTION_MAX = 2000
export const MAX_REPORT_PHOTOS = 3
export const DECISION_REASON_MIN = 5
export const DECISION_REASON_MAX = 500
export const ADMIN_REPORTS_PAGE_SIZE_DEFAULT = 20
export const ADMIN_REPORTS_PAGE_SIZE_MAX = 50
export const ADMIN_REPORTS_SEARCH_MAX = 120

/**
 * Nova denúncia (AC-01, AC-02). Alvo:
 * - `booking` + `booking_id`: o atendimento de que a pessoa participou;
 * - `account` + `booking_id`: a conta da outra parte desse atendimento;
 * - `account` + `provider_id`: o profissional do perfil público.
 * Fotos usam o mesmo formato e as mesmas conferências da galeria do perfil (JPG/PNG, base64, até 10 MB).
 */
export const createReportSchema = z.object({
    target_type: z.enum(['booking', 'account'], { error: 'Escolha o que você quer denunciar.' }),
    booking_id: z.uuid('Atendimento inválido.').optional(),
    provider_id: z.uuid('Profissional inválido.').optional(),
    category: z.enum(REPORT_CATEGORIES, { error: 'Escolha a categoria da denúncia.' }),
    description: z.string({ error: 'Conte o que aconteceu.' })
        .trim()
        .min(REPORT_DESCRIPTION_MIN, `Conte o que aconteceu com pelo menos ${REPORT_DESCRIPTION_MIN} caracteres.`)
        .max(REPORT_DESCRIPTION_MAX, `O relato deve ter no máximo ${REPORT_DESCRIPTION_MAX} caracteres.`),
    photos: z.array(publicPhotoSchema).max(MAX_REPORT_PHOTOS, `Envie no máximo ${MAX_REPORT_PHOTOS} fotos.`).default([]),
}).strict().superRefine((input, context) => {
    const both = Boolean(input.booking_id) && Boolean(input.provider_id)
    if (input.target_type === 'booking' && (!input.booking_id || input.provider_id)) {
        context.addIssue({ code: 'custom', path: ['booking_id'], message: 'Informe o atendimento denunciado.' })
    }
    if (input.target_type === 'account' && (both || (!input.booking_id && !input.provider_id))) {
        context.addIssue({ code: 'custom', path: ['target_type'], message: 'Informe a conta denunciada pelo atendimento ou pelo perfil.' })
    }
})

export const adminReportsListQuerySchema = z.object({
    status: z.enum(REPORT_STATUSES, { error: 'Situação inválida.' }).default('open'),
    // 072: busca por nome de quem denunciou ou de quem foi denunciado, e filtro por categoria.
    q: z.string({ error: 'Busca inválida.' }).trim().max(ADMIN_REPORTS_SEARCH_MAX, `A busca vai até ${ADMIN_REPORTS_SEARCH_MAX} caracteres.`).optional(),
    category: z.enum(REPORT_CATEGORIES, { error: 'Categoria inválida.' }).optional(),
    page: z.coerce.number({ error: 'Página inválida.' }).int('Página inválida.').min(1, 'Página inválida.').default(1),
    page_size: z.coerce.number({ error: 'Tamanho de página inválido.' })
        .int('Tamanho de página inválido.')
        .min(1, 'Tamanho de página inválido.')
        .max(ADMIN_REPORTS_PAGE_SIZE_MAX, `O tamanho de página vai até ${ADMIN_REPORTS_PAGE_SIZE_MAX}.`)
        .default(ADMIN_REPORTS_PAGE_SIZE_DEFAULT),
}).strict()

export const reportParamsSchema = z.object({
    reportId: z.uuid('Identificador inválido'),
}).strict()

export const reportPhotoParamsSchema = z.object({
    reportId: z.uuid('Identificador inválido'),
    photoId: z.uuid('Identificador inválido'),
}).strict()

/** Motivo obrigatório para arquivar, concluir e suspender (AC-05). */
export const reportDecisionSchema = z.object({
    reason: z.string({ error: 'Informe o motivo.' })
        .trim()
        .min(DECISION_REASON_MIN, `Descreva o motivo com pelo menos ${DECISION_REASON_MIN} caracteres.`)
        .max(DECISION_REASON_MAX, `O motivo deve ter no máximo ${DECISION_REASON_MAX} caracteres.`),
}).strict()

export type CreateReportInput = z.infer<typeof createReportSchema>
export type AdminReportsListQuery = z.infer<typeof adminReportsListQuerySchema>
export type ReportCategory = typeof REPORT_CATEGORIES[number]
export type ReportStatus = typeof REPORT_STATUSES[number]
