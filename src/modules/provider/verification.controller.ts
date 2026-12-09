import { Request, Response } from 'express'
import { AppError } from '../../shared/errors'
import { Role } from '../auth/user.types'
import {
    decideVerification,
    listVerificationRequests,
    readVerification,
    readVerificationAttachment,
    readVerificationDetail,
    readVerificationGalleryPhoto,
    submitVerification,
} from './verification.service'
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

/** 062, AC-05: detalhe do pedido para a equipe. */
export const getVerificationRequestDetail = async (req: Request, res: Response) => {
    res.status(200).json({ success: true, data: await readVerificationDetail(String(req.params.requestId)) })
}

/**
 * 062, AC-06 (D04): conteúdo de um anexo do cadastro, só para admin. A leitura fica no rastro
 * antes da resposta. Nada de cache compartilhado: o arquivo é dado pessoal.
 */
export const getVerificationAttachment = async (req: Request, res: Response) => {
    const file = await readVerificationAttachment(userId(req), String(req.params.requestId), String(req.params.attachmentId))
    res.status(200)
    res.setHeader('Content-Type', file.mimeType)
    res.setHeader('Content-Length', String(file.content.length))
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`)
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.end(file.content)
}

/** 062, AC-05: foto da galeria do profissional do pedido. */
export const getVerificationGalleryPhoto = async (req: Request, res: Response) => {
    const photo = await readVerificationGalleryPhoto(String(req.params.requestId), String(req.params.photoId))
    res.status(200)
    res.setHeader('Content-Type', photo.mimeType)
    res.setHeader('Content-Length', String(photo.content.length))
    res.setHeader('Cache-Control', 'private, no-store')
    res.end(photo.content)
}
