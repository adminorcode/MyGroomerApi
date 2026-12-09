import { Request, Response } from 'express'
import { hideReview, listAdminReviews, restoreReview } from './admin-reviews.service'
import { AdminReviewsListQuery, HideReviewInput } from './admin-reviews.schemas'

export const getAdminReviews = async (req: Request, res: Response) => {
    res.status(200).json({ success: true, data: await listAdminReviews(req.query as unknown as AdminReviewsListQuery) })
}

export const hideAdminReview = async (req: Request, res: Response) => {
    const result = await hideReview(req.user!.id, String(req.params.reviewId), req.body as HideReviewInput)
    res.status(200).json({ success: true, message: 'Avaliação ocultada.', notice_status: result.notice_status, data: result.review })
}

export const restoreAdminReview = async (req: Request, res: Response) => {
    const result = await restoreReview(req.user!.id, String(req.params.reviewId), req.body.reason)
    res.status(200).json({ success: true, message: 'Avaliação restaurada.', data: result.review })
}
