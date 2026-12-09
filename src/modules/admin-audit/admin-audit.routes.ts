import { Router } from 'express'
import { authenticate } from '../../shared/http/auth.middleware'
import { isAdmin } from '../../shared/http/role.middleware'
import { validateQuery } from '../../shared/http/validate.middleware'
import { getAdminAuditLog } from './admin-audit.controller'
import { adminAuditListQuerySchema } from './admin-audit.schemas'

/** Rastro das ações do admin (ticket 069). Só leitura e só papel `admin`: nenhuma rota edita ou apaga (AC-05). */
const router = Router()

router.get('/', authenticate, isAdmin, validateQuery(adminAuditListQuerySchema), getAdminAuditLog)

export default router
