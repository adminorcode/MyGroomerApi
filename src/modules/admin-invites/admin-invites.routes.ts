import { Router } from 'express'
import { authLimiter } from '../../config/rateLimit.config'
import { authenticate } from '../../shared/http/auth.middleware'
import { isAdmin } from '../../shared/http/role.middleware'
import { validate, validateParams, validateQuery } from '../../shared/http/validate.middleware'
import { getLocalOutbox, getTeam, postAccept, postCancel, postInvite, postLookup, postResend } from './admin-invites.controller'
import { acceptInviteSchema, createInviteSchema, inviteLookupSchema, inviteParamsSchema, localOutboxQuerySchema } from './admin-invites.schemas'

/**
 * Seção Equipe (070): admins ativos, convites pendentes, convidar, reenviar e cancelar. Só papel `admin`.
 * Não há rota para desativar ou rebaixar admin (D15).
 */
export const adminInvitesRouter = Router()

adminInvitesRouter.get('/', authenticate, isAdmin, getTeam)
adminInvitesRouter.get('/local-outbox', authenticate, isAdmin, validateQuery(localOutboxQuerySchema), getLocalOutbox)
adminInvitesRouter.post('/', authenticate, isAdmin, validate(createInviteSchema), postInvite)
adminInvitesRouter.post('/:inviteId/resend', authenticate, isAdmin, validateParams(inviteParamsSchema), postResend)
adminInvitesRouter.post('/:inviteId/cancel', authenticate, isAdmin, validateParams(inviteParamsSchema), postCancel)

/**
 * Link público do convite (fora da sessão). O token vai no corpo, não na URL, para não aparecer no log de acesso.
 */
export const publicInvitesRouter = Router()

publicInvitesRouter.post('/lookup', authLimiter, validate(inviteLookupSchema), postLookup)
publicInvitesRouter.post('/accept', authLimiter, validate(acceptInviteSchema), postAccept)
