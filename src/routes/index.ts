import { Router } from 'express'
import authRouter from '../modules/auth/auth.routes'
import categoryRouter from '../modules/catalog/category.routes'
import serviceRouter from '../modules/catalog/service.routes'
import providerServiceRouter from '../modules/provider/provider.routes'
import bookingRouter from '../modules/booking/booking.routes'
import paymentRouter from '../modules/payment/payment.routes'
import reviewRouter from '../modules/review/review.routes'
import conversationRouter from '../modules/conversation/conversation.routes'
import petRouter from '../modules/pet/pet.routes'
import professionalTypeRouter from '../modules/professional-type/professional-type.routes'
import customerAddressRouter from '../modules/customer-address/customer-address.routes'
import customerFavoriteRouter from '../modules/customer-favorite/customer-favorite.routes'
import providerVerificationAdminRouter from '../modules/provider/verification.routes'
import adminAuditRouter from '../modules/admin-audit/admin-audit.routes'
import adminBookingsRouter from '../modules/admin-bookings/admin-bookings.routes'
// 068: métricas do beta.
import adminMetricsRouter from '../modules/admin-metrics/admin-metrics.routes'
import adminUsersRouter from '../modules/admin-users/admin-users.routes'
import { adminReportRouter, reportRouter } from '../modules/abuse-report/abuse-report.routes'
import { adminInvitesRouter, publicInvitesRouter } from '../modules/admin-invites/admin-invites.routes'
import adminReviewsRouter from '../modules/admin-reviews/admin-reviews.routes'


const router = Router()
router.use('/auth', authRouter)
router.use('/categories', categoryRouter)
router.use('/services', serviceRouter)
router.use('/providers', providerServiceRouter)
router.use('/bookings', bookingRouter)
router.use('/payments', paymentRouter)
router.use('/reviews', reviewRouter)
router.use('/conversations', conversationRouter)
router.use('/pets', petRouter)
router.use('/professional-types', professionalTypeRouter)
router.use('/customer-addresses', customerAddressRouter)
router.use('/customer-favorites', customerFavoriteRouter)
router.use('/admin/provider-verifications', providerVerificationAdminRouter)
router.use('/admin/audit-log', adminAuditRouter)
router.use('/admin/bookings', adminBookingsRouter)
// 068: métricas do beta.
router.use('/admin/metrics', adminMetricsRouter)
router.use('/admin/users', adminUsersRouter)
router.use('/reports', reportRouter)
router.use('/admin/reports', adminReportRouter)
router.use('/admin/invites', adminInvitesRouter)
router.use('/invites', publicInvitesRouter)
router.use('/admin/reviews', adminReviewsRouter)

export default router