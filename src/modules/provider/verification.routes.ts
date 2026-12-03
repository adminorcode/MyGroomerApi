import { Router } from 'express'
import { authenticate } from '../../shared/http/auth.middleware'
import { isAdmin } from '../../shared/http/role.middleware'
import { validate, validateParams, validateQuery } from '../../shared/http/validate.middleware'
import { approveVerificationRequest, getVerificationRequests, returnVerificationRequest } from './verification.controller'
import { returnVerificationSchema, verificationListQuerySchema, verificationRequestParamsSchema } from './verification.schemas'

/** Rotas da equipe para validar cadastros profissionais (plano 058). Só papel `admin`. */
const router = Router()

router.get('/', authenticate, isAdmin, validateQuery(verificationListQuerySchema), getVerificationRequests)
router.post('/:requestId/approve', authenticate, isAdmin, validateParams(verificationRequestParamsSchema), approveVerificationRequest)
router.post('/:requestId/return', authenticate, isAdmin, validateParams(verificationRequestParamsSchema), validate(returnVerificationSchema), returnVerificationRequest)

export default router
