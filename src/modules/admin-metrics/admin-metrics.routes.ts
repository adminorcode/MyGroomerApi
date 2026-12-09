import { Router } from 'express'
import { authenticate } from '../../shared/http/auth.middleware'
import { isAdmin } from '../../shared/http/role.middleware'
import { validateQuery } from '../../shared/http/validate.middleware'
import { getAdminMetrics } from './admin-metrics.controller'
import { adminMetricsQuerySchema } from './admin-metrics.schemas'

/** Métricas do beta (ticket 068). Só leitura e só papel `admin`. */
const router = Router()

router.get('/', authenticate, isAdmin, validateQuery(adminMetricsQuerySchema), getAdminMetrics)

export default router
