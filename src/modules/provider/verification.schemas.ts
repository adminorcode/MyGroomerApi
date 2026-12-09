import { z } from 'zod'

export const VERIFICATION_REASON_MAX = 500

export const verificationRequestParamsSchema = z.object({
    requestId: z.uuid('Identificador inválido'),
}).strict()

/** 062: anexo do cadastro ligado ao pedido (foto do documento ou evidência). */
export const verificationAttachmentParamsSchema = z.object({
    requestId: z.uuid('Identificador inválido'),
    attachmentId: z.uuid('Identificador inválido'),
}).strict()

/** 062: foto da galeria do profissional do pedido. */
export const verificationGalleryParamsSchema = z.object({
    requestId: z.uuid('Identificador inválido'),
    photoId: z.uuid('Identificador inválido'),
}).strict()

export const verificationListQuerySchema = z.object({
    status: z.enum(['pending', 'approved', 'changes_requested'], { error: 'Situação inválida.' }).optional(),
    provider_id: z.uuid('Identificador inválido').optional(),
}).strict()

export const returnVerificationSchema = z.object({
    reason: z.string({ error: 'Informe o motivo da devolução.' })
        .trim()
        .min(1, 'Informe o motivo da devolução.')
        .max(VERIFICATION_REASON_MAX, `O motivo deve ter no máximo ${VERIFICATION_REASON_MAX} caracteres.`),
}).strict()

export type VerificationListQuery = z.infer<typeof verificationListQuerySchema>
