import { Router } from 'express'
import { authenticate } from '../../shared/http/auth.middleware'
import { isAdmin } from '../../shared/http/role.middleware'
import { validate, validateParams, validateQuery } from '../../shared/http/validate.middleware'
import { getAdminUser, getAdminUsers, reactivateAdminUser, suspendAdminUser } from './admin-users.controller'
import { accountReasonSchema, adminUserParamsSchema, adminUsersListQuerySchema } from './admin-users.schemas'

/** Seção Usuários da área de admin (ticket 065). Só papel `admin`. */
const router = Router()

router.get('/', authenticate, isAdmin, validateQuery(adminUsersListQuerySchema), getAdminUsers)
router.get('/:userId', authenticate, isAdmin, validateParams(adminUserParamsSchema), getAdminUser)
router.post('/:userId/suspend', authenticate, isAdmin, validateParams(adminUserParamsSchema), validate(accountReasonSchema), suspendAdminUser)
router.post('/:userId/reactivate', authenticate, isAdmin, validateParams(adminUserParamsSchema), validate(accountReasonSchema), reactivateAdminUser)

export default router
