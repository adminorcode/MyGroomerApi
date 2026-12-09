import { Router } from 'express'
import { authenticate } from '../../shared/http/auth.middleware'
import { isAdmin } from '../../shared/http/role.middleware'
import { validate, validateParams, validateQuery } from '../../shared/http/validate.middleware'
import {
    approveVerificationRequest,
    getVerificationAttachment,
    getVerificationGalleryPhoto,
    getVerificationRequestDetail,
    getVerificationRequests,
    returnVerificationRequest,
} from './verification.controller'
import {
    returnVerificationSchema,
    verificationAttachmentParamsSchema,
    verificationGalleryParamsSchema,
    verificationListQuerySchema,
    verificationRequestParamsSchema,
} from './verification.schemas'

/** Rotas da equipe para validar cadastros profissionais (plano 058). Só papel `admin`. */
const router = Router()

router.get('/', authenticate, isAdmin, validateQuery(verificationListQuerySchema), getVerificationRequests)
// 062: detalhe, anexo do cadastro (leitura gravada no rastro) e fotos da galeria.
router.get('/:requestId', authenticate, isAdmin, validateParams(verificationRequestParamsSchema), getVerificationRequestDetail)
router.get('/:requestId/attachments/:attachmentId', authenticate, isAdmin, validateParams(verificationAttachmentParamsSchema), getVerificationAttachment)
router.get('/:requestId/gallery/:photoId', authenticate, isAdmin, validateParams(verificationGalleryParamsSchema), getVerificationGalleryPhoto)
router.post('/:requestId/approve', authenticate, isAdmin, validateParams(verificationRequestParamsSchema), approveVerificationRequest)
router.post('/:requestId/return', authenticate, isAdmin, validateParams(verificationRequestParamsSchema), validate(returnVerificationSchema), returnVerificationRequest)

export default router
