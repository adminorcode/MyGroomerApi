import { z } from 'zod'
import { requireCustomerPhone } from '../auth/auth.schemas'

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

export const ADMIN_USER_NAME_MAX = 160
export const ADMIN_USER_ADDRESS_MAX = 200

/**
 * Edição da conta pelo admin (075). Só os campos enviados mudam; pelo menos um é obrigatório.
 * Telefone no formato do cadastro (E.164, regra BR); `null` apaga (só vale para profissional,
 * conferido no serviço). Endereço vazio vira `null`. Motivo obrigatório, como na suspensão (D05).
 */
export const updateAdminUserSchema = z.object({
    name: z.string({ error: 'Informe o nome.' }).trim().min(1, 'Informe o nome.')
        .max(ADMIN_USER_NAME_MAX, `O nome vai até ${ADMIN_USER_NAME_MAX} caracteres.`).optional(),
    email: z.string({ error: 'Informe um e-mail válido.' }).trim()
        .pipe(z.email({ error: 'Informe um e-mail válido.' }).max(254, 'Informe um e-mail válido.')).optional(),
    phone_number: z.string({ error: 'Informe um telefone válido.' }).trim().nullable().optional()
        .superRefine((phone, ctx) => {
            if (phone) requireCustomerPhone(phone, ctx)
        })
        .transform(phone => (phone === '' ? null : phone)),
    address: z.string({ error: 'Endereço inválido.' }).trim()
        .max(ADMIN_USER_ADDRESS_MAX, `O endereço vai até ${ADMIN_USER_ADDRESS_MAX} caracteres.`)
        .nullable().optional()
        .transform(address => (address === '' ? null : address)),
    role: z.enum(['customer', 'provider'], { error: 'Papel inválido.' }).optional(),
    reason: accountReasonSchema.shape.reason,
}).strict().refine(
    data => ['name', 'email', 'phone_number', 'address', 'role'].some(key => data[key as keyof typeof data] !== undefined),
    { message: 'Informe ao menos um campo para alterar.' },
)

export type UpdateAdminUserInput = z.infer<typeof updateAdminUserSchema>
export type AdminUsersListQuery = z.infer<typeof adminUsersListQuerySchema>
