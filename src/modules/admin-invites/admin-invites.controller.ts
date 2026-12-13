import { NextFunction, Request, Response } from 'express'
import { isLocalTestMode } from '../../config/runtime.config'
import { AppError } from '../../shared/errors'
import { readLocalInviteOutbox } from './admin-invites.emails'
import {
    acceptAdminInvite,
    cancelAdminInvite,
    createAdminInvite,
    getAdminTeam,
    InviteFieldError,
    InviteNotValidError,
    lookupInvite,
    resendAdminInvite,
} from './admin-invites.service'

/** Erros com campo (409/400 no `email`) e link sem validade (410 com `code`) saem no formato da validação. */
const respondKnown = (error: unknown, res: Response): boolean => {
    if (error instanceof InviteFieldError) {
        res.status(error.statusCode).json({ success: false, message: error.message, errors: [{ field: error.field, message: error.message }] })
        return true
    }
    if (error instanceof InviteNotValidError) {
        res.status(error.statusCode).json({ success: false, message: error.message, code: error.code })
        return true
    }
    return false
}

const handled = (handler: (req: Request, res: Response) => Promise<void>) =>
    async (req: Request, res: Response, next: NextFunction) => {
        try {
            await handler(req, res)
        } catch (error) {
            if (!respondKnown(error, res)) next(error)
        }
    }

export const getTeam = handled(async (_req, res) => {
    res.status(200).json({ success: true, data: await getAdminTeam() })
})

export const postInvite = handled(async (req, res) => {
    const result = await createAdminInvite(req.user!.id, req.body)
    res.status(201).json({ success: true, message: 'Convite enviado.', notice_status: result.notice_status, data: result.invite })
})

export const postResend = handled(async (req, res) => {
    const result = await resendAdminInvite(req.user!.id, String(req.params.inviteId))
    res.status(201).json({ success: true, message: 'Convite reenviado. O link anterior não vale mais.', notice_status: result.notice_status, data: result.invite })
})

export const postCancel = handled(async (req, res) => {
    const result = await cancelAdminInvite(req.user!.id, String(req.params.inviteId))
    res.status(200).json({ success: true, message: 'Convite cancelado.', data: result })
})

/** Registro local dos e-mails de convite (AC-05). Só com `LOCAL_TEST_MODE=true`; fora dele a rota não existe. */
export const getLocalOutbox = handled(async (req, res) => {
    if (!isLocalTestMode()) throw new AppError('Não encontrado', 404)
    const email = typeof req.query.email === 'string' ? req.query.email : undefined
    res.status(200).json({ success: true, data: readLocalInviteOutbox(email) })
})

export const postLookup = handled(async (req, res) => {
    res.status(200).json({ success: true, data: await lookupInvite(req.body.token) })
})

export const postAccept = handled(async (req, res) => {
    res.status(201).json(await acceptAdminInvite(req.body))
})
