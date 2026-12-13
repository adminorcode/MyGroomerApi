import { z } from 'zod'

export const ADMIN_USERS_PAGE_SIZE_DEFAULT = 20
export const ADMIN_USERS_PAGE_SIZE_MAX = 50
export const ADMIN_USERS_QUERY_MAX = 120
export const ACCOUNT_REASON_MIN = 5
export const ACCOUNT_REASON_MAX = 500

/** Busca da seção Usuários (065, AC-01): nome ou e-mail, só tutores e profissionais. */
export const adminUsersListQuerySchema = z.object({
    q: z.string().trim().max(ADMIN_USERS_QUERY_MAX, `A busca vai até ${ADMIN_USERS_QUERY_MAX} caracteres.`).optional()
        .transform(value => (value ? value : undefined)),
    role: z.enum(['customer', 'provider'], { error: 'Papel inválido.' }).optional(),
    status: z.enum(['active', 'suspended'], { error: 'Situação inválida.' }).optional(),
    page: z.coerce.number({ error: 'Página inválida.' }).int('Página inválida.').min(1, 'Página inválida.').default(1),
    page_size: z.coerce.number({ error: 'Tamanho de página inválido.' })
        .int('Tamanho de página inválido.')
        .min(1, 'Tamanho de página inválido.')
        .max(ADMIN_USERS_PAGE_SIZE_MAX, `O tamanho de página vai até ${ADMIN_USERS_PAGE_SIZE_MAX}.`)
        .default(ADMIN_USERS_PAGE_SIZE_DEFAULT),
}).strict()

export const adminUserParamsSchema = z.object({
    userId: z.uuid('Identificador inválido'),
}).strict()

/** Motivo obrigatório para suspender e reativar (D05). */
export const accountReasonSchema = z.object({
    reason: z.string({ error: 'Informe o motivo.' })
        .trim()
        .min(ACCOUNT_REASON_MIN, `Descreva o motivo com pelo menos ${ACCOUNT_REASON_MIN} caracteres.`)
        .max(ACCOUNT_REASON_MAX, `O motivo deve ter no máximo ${ACCOUNT_REASON_MAX} caracteres.`),
}).strict()

export type AdminUsersListQuery = z.infer<typeof adminUsersListQuerySchema>
