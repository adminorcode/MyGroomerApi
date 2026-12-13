import { json, Router } from 'express'
import { authenticate } from '../../shared/http/auth.middleware'
import { isAdmin } from '../../shared/http/role.middleware'
import { validate, validateParams, validateQuery } from '../../shared/http/validate.middleware'
import {
    archiveAdminReport,
    concludeAdminReport,
    getAdminReport,
    getAdminReportPhoto,
    getAdminReports,
    postReport,
    suspendReportedAdminAccount,
} from './abuse-report.controller'
import {
    adminReportsListQuerySchema,
    createReportSchema,
    reportDecisionSchema,
    reportParamsSchema,
    reportPhotoParamsSchema,
} from './abuse-report.schemas'

/**
 * Denúncias de tutores e profissionais (ticket 067). Só criação: não há rota para listar,
 * editar nem apagar a própria denúncia (AC-03, AC-06). O corpo com fotos é lido depois da
 * autenticação (o parser padrão pula esta rota em `app.ts`), com o mesmo limite da galeria.
 */
export const reportRouter = Router()
reportRouter.post('/', authenticate, json({ limit: '50mb' }), validate(createReportSchema), postReport)

/** Seção Denúncias da área de admin (ticket 067). Só papel `admin`. Nenhuma rota edita ou apaga texto e fotos. */
export const adminReportRouter = Router()
adminReportRouter.get('/', authenticate, isAdmin, validateQuery(adminReportsListQuerySchema), getAdminReports)
adminReportRouter.get('/:reportId', authenticate, isAdmin, validateParams(reportParamsSchema), getAdminReport)
adminReportRouter.get('/:reportId/photos/:photoId', authenticate, isAdmin, validateParams(reportPhotoParamsSchema), getAdminReportPhoto)
adminReportRouter.post('/:reportId/archive', authenticate, isAdmin, validateParams(reportParamsSchema), validate(reportDecisionSchema), archiveAdminReport)
adminReportRouter.post('/:reportId/conclude', authenticate, isAdmin, validateParams(reportParamsSchema), validate(reportDecisionSchema), concludeAdminReport)
adminReportRouter.post('/:reportId/suspend', authenticate, isAdmin, validateParams(reportParamsSchema), validate(reportDecisionSchema), suspendReportedAdminAccount)
