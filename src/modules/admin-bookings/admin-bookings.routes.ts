import { Router } from 'express'
import { authenticate } from '../../shared/http/auth.middleware'
import { isAdmin } from '../../shared/http/role.middleware'
import { validateParams, validateQuery } from '../../shared/http/validate.middleware'
import { getAdminBooking, getAdminBookings } from './admin-bookings.controller'
import { adminBookingIdSchema, adminBookingListQuerySchema } from './admin-bookings.schemas'

/**
 * Consulta de atendimentos da equipe (ticket 064). Só leitura e só papel `admin` (D10):
 * não há rota de cancelar, reagendar ou trocar status aqui.
 */
const router = Router()

router.get('/', authenticate, isAdmin, validateQuery(adminBookingListQuerySchema), getAdminBookings)
router.get('/:id', authenticate, isAdmin, validateParams(adminBookingIdSchema), getAdminBooking)

export default router
