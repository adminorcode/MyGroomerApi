import { z } from 'zod'
import { BookingStatus } from './booking.types'

const isCalendarDate = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
    const [year, month, day] = value.split('-').map(Number)
    const probe = new Date(Date.UTC(year!, month! - 1, day))
    return probe.getUTCFullYear() === year && probe.getUTCMonth() === month! - 1 && probe.getUTCDate() === day
}

export const TUTOR_PRODUCTS_MAX_LENGTH = 500

export const bookingSlotsQuerySchema = z.object({
    provider_service_id: z.uuid('Serviço do groomer inválido'),
    pet_id: z.uuid('Selecione um pet'),
    date: z.string().refine(isCalendarDate, { message: 'Informe uma data válida no formato YYYY-MM-DD' }),
    reschedule_booking_id: z.uuid('Agendamento inválido').optional(),
    // Plano 036: coordenadas do endereço do atendimento, para estimar o deslocamento.
    customer_latitude: z.coerce.number().min(-90).max(90).optional(),
    customer_longitude: z.coerce.number().min(-180).max(180).optional(),
}).strict().refine(
    data => (data.customer_latitude === undefined) === (data.customer_longitude === undefined),
    { message: 'Informe latitude e longitude juntas', path: ['customer_latitude'] },
)

export const rescheduleBookingSchema = z.object({
    scheduled_at: z.iso.datetime().refine(
        date => new Date(date) > new Date(),
        { message: 'A data deve estar no futuro' },
    ),
}).strict()

export const bookingIdSchema = z.object({
    id: z.uuid('Agendamento inválido'),
})

export const createBookingSchema = z.object({
    pet_id: z.uuid('Selecione um pet'),
    provider_service_id: z.uuid('Serviço do groomer inválido'),
    scheduled_at: z.iso.datetime().refine(
        date => new Date(date) > new Date(),
        { message: 'A data deve estar no futuro' },
    ),
    customer_location: z.string().min(1, 'O local é obrigatório'),
    customer_latitude: z.number().min(-90).max(90).optional(),
    customer_longitude: z.number().min(-180).max(180).optional(),
    brings_own_products: z.boolean().optional(),
    tutor_products: z.string().max(TUTOR_PRODUCTS_MAX_LENGTH, `Use até ${TUTOR_PRODUCTS_MAX_LENGTH} caracteres`).nullable().optional(),
}).superRefine((data, ctx) => {
    if (data.brings_own_products && !data.tutor_products?.trim()) {
        ctx.addIssue({
            code: 'custom',
            path: ['tutor_products'],
            message: 'Informe quais produtos você vai fornecer',
        })
    }
    const hasLatitude = data.customer_latitude !== undefined
    const hasLongitude = data.customer_longitude !== undefined
    if (hasLatitude !== hasLongitude) {
        ctx.addIssue({
            code: 'custom',
            path: ['customer_latitude'],
            message: 'Informe latitude e longitude juntas',
        })
    }
})

export const changeBookingStatusSchema = z.object({
    booking_status: z.enum(Object.values(BookingStatus) as [string, ...string[]]),
})

export type CreateBookingSchema = z.infer<typeof createBookingSchema>
export type ChangeBookingStatusSchema = z.infer<typeof changeBookingStatusSchema>
