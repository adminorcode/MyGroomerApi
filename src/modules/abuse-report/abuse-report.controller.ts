import { Request, Response } from 'express'
import {
    createReport,
    decideReport,
    getAdminReportDetail,
    listAdminReports,
    readReportPhoto,
    REPORT_RECEIVED_MESSAGE,
    suspendReportedAccount,
} from './abuse-report.service'
import { AdminReportsListQuery, CreateReportInput } from './abuse-report.schemas'

/** Quem denuncia recebe só a confirmação e o id (AC-02); nada sobre o andamento. */
export const postReport = async (req: Request, res: Response) => {
    const report = await createReport(req.user!.id, req.user!.role, req.body as CreateReportInput)
    res.status(201).json({ success: true, message: REPORT_RECEIVED_MESSAGE, data: report })
}

export const getAdminReports = async (req: Request, res: Response) => {
    res.status(200).json({ success: true, data: await listAdminReports(req.query as unknown as AdminReportsListQuery) })
}

export const getAdminReport = async (req: Request, res: Response) => {
    res.status(200).json({ success: true, data: await getAdminReportDetail(String(req.params.reportId)) })
}

export const getAdminReportPhoto = async (req: Request, res: Response) => {
    const photo = await readReportPhoto(String(req.params.reportId), String(req.params.photoId))
    res.status(200)
    res.setHeader('Content-Type', photo.mimeType)
    res.setHeader('Content-Length', String(photo.content.length))
    res.setHeader('Cache-Control', 'private, no-store')
    res.end(photo.content)
}

const decide = (status: 'archived' | 'concluded', message: string) => async (req: Request, res: Response) => {
    const reportId = String(req.params.reportId)
    await decideReport(req.user!.id, reportId, status, req.body.reason)
    res.status(200).json({ success: true, message, data: await getAdminReportDetail(reportId) })
}

export const archiveAdminReport = decide('archived', 'Denúncia arquivada.')
export const concludeAdminReport = decide('concluded', 'Denúncia concluída.')

export const suspendReportedAdminAccount = async (req: Request, res: Response) => {
    const reportId = String(req.params.reportId)
    const noticeStatus = await suspendReportedAccount(req.user!.id, reportId, req.body.reason)
    res.status(200).json({ success: true, message: 'Conta suspensa de forma cautelar.', notice_status: noticeStatus, data: await getAdminReportDetail(reportId) })
}
