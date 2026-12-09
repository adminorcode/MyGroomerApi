import { Request, Response } from 'express'
import { listAdminAuditLog } from './admin-audit.service'
import { AdminAuditListQuery } from './admin-audit.schemas'

export const getAdminAuditLog = async (req: Request, res: Response) => {
    res.status(200).json({ success: true, data: await listAdminAuditLog(req.query as unknown as AdminAuditListQuery) })
}
