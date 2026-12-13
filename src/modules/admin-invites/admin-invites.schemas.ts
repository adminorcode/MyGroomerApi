import { z } from 'zod'

export const INVITE_NAME_MAX = 160
export const INVITE_EMAIL_MAX = 254
/** Token do link: 32 bytes aleatórios em hexadecimal. */
export const INVITE_TOKEN_PATTERN = /^[0-9a-f]{64}$/

/** Mesma regra de senha do cadastro atual (`auth.schemas.ts`, `registerAuthSchema`). */
const passwordSchema = z.string({ error: 'A senha deve ter pelo menos 8 caracteres' })
    .min(8, 'A senha deve ter pelo menos 8 caracteres')
    .regex(/[A-Z]/, 'A senha deve ter pelo menos uma letra maiúscula')
    .regex(/[a-z]/, 'A senha deve ter pelo menos uma letra minúscula')
    .regex(/[0-9]/, 'A senha deve ter pelo menos um número')
    .regex(/[^a-zA-Z0-9]/, 'A senha deve ter pelo menos um caractere especial')

const nameSchema = z.string({ error: 'Informe o nome.' })
    .trim()
    .min(1, 'Informe o nome.')
    .max(INVITE_NAME_MAX, `O nome deve ter no máximo ${INVITE_NAME_MAX} caracteres.`)

/** E-mail normalizado (sem espaços, minúsculas) antes da validação do formato. */
export const inviteEmailSchema = z.string({ error: 'Informe o e-mail.' })
    .transform(value => value.replace(/\s+/g, '').toLowerCase())
    .pipe(z.email({ error: 'Informe um e-mail válido.' }).max(INVITE_EMAIL_MAX, 'Informe um e-mail válido.'))

/** Convidar (AC-01, AC-mascara). */
export const createInviteSchema = z.object({
    name: nameSchema,
    email: inviteEmailSchema,
}).strict()

export const inviteParamsSchema = z.object({
    inviteId: z.uuid('Identificador inválido'),
}).strict()

/** Consulta pública do convite pelo token (no corpo, para o token não ir para o log de acesso). */
export const inviteLookupSchema = z.object({
    token: z.string({ error: 'Convite inválido.' }).trim(),
}).strict()

/** Aceite (AC-03): nome confirmado e senha pela regra do cadastro. */
export const acceptInviteSchema = z.object({
    token: z.string({ error: 'Convite inválido.' }).trim(),
    name: nameSchema,
    password: passwordSchema,
}).strict()

export const localOutboxQuerySchema = z.object({
    email: inviteEmailSchema.optional(),
}).strict()
