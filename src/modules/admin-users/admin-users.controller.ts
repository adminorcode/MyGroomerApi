import { Request, Response } from 'express'
import { getAdminUserDetail, listAdminUsers, reactivateUser, suspendUser, updateUser } from './admin-users.service'
import { AdminUsersListQuery } from './admin-users.schemas'

export const getAdminUsers = async (req: Request, res: Response) => {
    res.status(200).json({ success: true, data: await listAdminUsers(req.query as unknown as AdminUsersListQuery) })
}

export const getAdminUser = async (req: Request, res: Response) => {
    res.status(200).json({ success: true, data: await getAdminUserDetail(String(req.params.userId)) })
}

export const suspendAdminUser = async (req: Request, res: Response) => {
    const userId = String(req.params.userId)
    const change = await suspendUser(req.user!.id, userId, req.body.reason, { source: 'admin_users' })
    res.status(200).json({ success: true, message: 'Conta suspensa.', notice_status: change.notice_status, data: await getAdminUserDetail(userId) })
}

export const reactivateAdminUser = async (req: Request, res: Response) => {
    const userId = String(req.params.userId)
    const change = await reactivateUser(req.user!.id, userId, req.body.reason, { source: 'admin_users' })
    res.status(200).json({ success: true, message: 'Conta reativada.', notice_status: change.notice_status, data: await getAdminUserDetail(userId) })
}

export const updateAdminUser = async (req: Request, res: Response) => {
    const userId = String(req.params.userId)
    const update = await updateUser(req.user!.id, userId, req.body)
    const message = update.changed.length === 0 ? 'Nada mudou.' : 'Conta atualizada.'
    res.status(200).json({ success: true, message, changed: update.changed, data: await getAdminUserDetail(userId) })
}
