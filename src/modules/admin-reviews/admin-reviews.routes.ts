import { Router } from 'express'
import { authenticate } from '../../shared/http/auth.middleware'
import { isAdmin } from '../../shared/http/role.middleware'
import { validate, validateParams, validateQuery } from '../../shared/http/validate.middleware'
import { getAdminReviews, hideAdminReview, restoreAdminReview } from './admin-reviews.controller'
import { adminReviewParamsSchema, adminReviewsListQuerySchema, hideReviewSchema, restoreReviewSchema } from './admin-reviews.schemas'

/**
 * Seção Avaliações da área de admin (ticket 066, D06). Só papel `admin`.
 * Nenhuma rota edita nota ou texto (AC-02): só ocultar e restaurar.
 */
const router = Router()

router.get('/', authenticate, isAdmin, validateQuery(adminReviewsListQuerySchema), getAdminReviews)
router.post('/:reviewId/hide', authenticate, isAdmin, validateParams(adminReviewParamsSchema), validate(hideReviewSchema), hideAdminReview)
router.post('/:reviewId/restore', authenticate, isAdmin, validateParams(adminReviewParamsSchema), validate(restoreReviewSchema), restoreAdminReview)

export default router
