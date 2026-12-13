import { Request, Response } from 'express'
import { getAdminBookingDetail, listAdminBookings } from './admin-bookings.service'
import { AdminBookingListQuery } from './admin-bookings.schemas'

export const getAdminBookings = async (req: Request, res: Response) => {
    res.status(200).json({ success: true, data: await listAdminBookings(req.query as unknown as AdminBookingListQuery) })
}

export const getAdminBooking = async (req: Request, res: Response) => {
    res.status(200).json({ success: true, data: await getAdminBookingDetail(String(req.params.id)) })
}
