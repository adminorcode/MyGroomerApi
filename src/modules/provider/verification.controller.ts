import { Request, Response } from 'express'
import { AppError } from '../../shared/errors'
import { Role } from '../auth/user.types'
import { decideVerification, listVerificationRequests, readVerification, submitVerification } from './verification.service'
import { VerificationListQuery } from './verification.schemas'

const userId = (req: Request): string => {
    if (!req.user) throw new AppError('Não autorizado', 401)
    return req.user.id
}

const ownProvider = (req: Request): string => {
    const id = userId(req)
    if (req.user!.role !== Role.PROVIDER) throw new AppError('Este cadastro é exclusivo de profissionais.', 403)
    return id
}

export const postVerificationRequest = async (req: Request, res: Response) => {
    const { created, situation } = await submitVerification(ownProvider(req))
    res.status(created ? 201 : 200).json({ success: true, data: situation })
}

export const getVerification = async (req: Request, res: Response) => {
    res.status(200).json({ success: true, data: await readVerification(ownProvider(req)) })
}

export const getVerificationRequests = async (req: Request, res: Response) => {
    res.status(200).json({ success: true, data: await listVerificationRequests(req.query as VerificationListQuery) })
}

export const approveVerificationRequest = async (req: Request, res: Response) => {
    const item = await decideVerification(userId(req), String(req.params.requestId), 'approved', null)
    res.status(200).json({ success: true, data: item })
}

export const returnVerificationRequest = async (req: Request, res: Response) => {
    const item = await decideVerification(userId(req), String(req.params.requestId), 'changes_requested', req.body.reason)
    res.status(200).json({ success: true, data: item })
}
