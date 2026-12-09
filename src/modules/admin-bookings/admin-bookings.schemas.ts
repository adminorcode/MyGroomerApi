import { z } from 'zod'
import { BookingStatus } from '../booking/booking.types'

export const ADMIN_BOOKINGS_PAGE_SIZE_DEFAULT = 20
export const ADMIN_BOOKINGS_PAGE_SIZE_MAX = 50
export const ADMIN_BOOKINGS_SEARCH_MAX = 100
/** Anos aceitos no período: mesma regra da máscara `dd/mm/aaaa` do app (064, AC-mascara). */
export const ADMIN_BOOKINGS_YEAR_MIN = 2000
export const ADMIN_BOOKINGS_YEAR_MAX = 2100

const INVALID_DATE = 'Data inválida. Use uma data real no formato AAAA-MM-DD.'

/** Data de calendário existente (`2026-02-30` é recusada), com ano entre 2000 e 2100. */
export const isAdminCalendarDate = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
    const [year, month, day] = value.split('-').map(Number)
    if (year! < ADMIN_BOOKINGS_YEAR_MIN || year! > ADMIN_BOOKINGS_YEAR_MAX) return false
    const probe = new Date(Date.UTC(year!, month! - 1, day))
    return probe.getUTCFullYear() === year && probe.getUTCMonth() === month! - 1 && probe.getUTCDate() === day
}

const calendarDate = z.string({ error: INVALID_DATE }).trim().refine(isAdminCalendarDate, { message: INVALID_DATE })

export const adminBookingListQuerySchema = z.object({
    status: z.enum(Object.values(BookingStatus) as [BookingStatus, ...BookingStatus[]], { error: 'Status inválido.' }).optional(),
    /** Primeiro dia do período (data do atendimento, horário de Brasília), inclusive. */
    from: calendarDate.optional(),
    /** Último dia do período, inclusive. */
    to: calendarDate.optional(),
    /** Parte do nome do tutor ou do profissional, sem diferenciar maiúsculas. */
    q: z.string().trim().max(ADMIN_BOOKINGS_SEARCH_MAX, `A busca vai até ${ADMIN_BOOKINGS_SEARCH_MAX} caracteres.`)
        .optional()
        .transform(value => value ? value : undefined),
    page: z.coerce.number({ error: 'Página inválida.' }).int('Página inválida.').min(1, 'Página inválida.').default(1),
    page_size: z.coerce.number({ error: 'Tamanho de página inválido.' })
        .int('Tamanho de página inválido.')
        .min(1, 'Tamanho de página inválido.')
        .max(ADMIN_BOOKINGS_PAGE_SIZE_MAX, `O tamanho de página vai até ${ADMIN_BOOKINGS_PAGE_SIZE_MAX}.`)
        .default(ADMIN_BOOKINGS_PAGE_SIZE_DEFAULT),
}).strict().superRefine((query, ctx) => {
    if (query.from && query.to && query.to < query.from) {
        ctx.addIssue({ code: 'custom', path: ['to'], message: 'A data final não pode ser anterior à data inicial.' })
    }
})

export type AdminBookingListQuery = z.infer<typeof adminBookingListQuerySchema>

export const adminBookingIdSchema = z.object({
    id: z.uuid('Atendimento inválido.'),
})
