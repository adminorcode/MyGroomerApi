import { z } from 'zod'

export const ADMIN_AUDIT_PAGE_SIZE_DEFAULT = 20
export const ADMIN_AUDIT_PAGE_SIZE_MAX = 100

export const adminAuditListQuerySchema = z.object({
    target_type: z.string().trim().regex(/^[a-z][a-z0-9_]*$/, 'Tipo de alvo inválido.').max(60, 'Tipo de alvo inválido.').optional(),
    target_id: z.string().trim().min(1, 'Alvo inválido.').max(200, 'Alvo inválido.').optional(),
    actor_id: z.uuid('Identificador inválido').optional(),
    page: z.coerce.number({ error: 'Página inválida.' }).int('Página inválida.').min(1, 'Página inválida.').default(1),
    page_size: z.coerce.number({ error: 'Tamanho de página inválido.' })
        .int('Tamanho de página inválido.')
        .min(1, 'Tamanho de página inválido.')
        .max(ADMIN_AUDIT_PAGE_SIZE_MAX, `O tamanho de página vai até ${ADMIN_AUDIT_PAGE_SIZE_MAX}.`)
        .default(ADMIN_AUDIT_PAGE_SIZE_DEFAULT),
}).strict()

export type AdminAuditListQuery = z.infer<typeof adminAuditListQuerySchema>
