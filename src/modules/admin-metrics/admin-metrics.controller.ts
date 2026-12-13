import { Request, Response } from 'express'
import { readAdminMetrics } from './admin-metrics.service'
import { AdminMetricsQuery } from './admin-metrics.schemas'

export const getAdminMetrics = async (req: Request, res: Response) => {
    const query = req.query as unknown as AdminMetricsQuery
    res.status(200).json({ success: true, data: await readAdminMetrics(query.week) })
}
