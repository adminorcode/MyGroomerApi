import { PoolClient } from 'pg'
import { execute, sql } from '../../shared/db/drizzle'
import { readAgendaOccupancy } from './agenda.service'
import { providerServices } from './provider.table'
import { readWeeklyAvailability } from './weekly-availability.service'
import { OccupiedInterval, saoPauloParts, scheduleWarnings } from './weekly-availability.slots'

/**
 * Plano 036 (revisão de 08/12): avisos de possível conflito na agenda, só para o profissional.
 * Valem enquanto houver chance de conflito: atendimento ativo (pendente, aceito, a caminho ou em andamento)
 * que ainda não terminou.
 * `travel`: o deslocamento estimado (com folga de 10%) cruza outro atendimento.
 * `daily_cap`: com o pedido, os atendimentos do dia somam mais de 12 horas.
 */
export type BookingScheduleWarning =
    | { kind: 'travel', other_starts_at: string }
    | { kind: 'daily_cap', load_minutes: number, cap_minutes: number }

export type ScheduleWarningTarget = {
    id: string
    scheduled_at: Date | string
    duration_minutes?: number | string | null
    travel_minutes?: number | string | null
}

const positiveInt = (value: number | string | null | undefined): number | null => {
    if (value == null || value === '') return null
    const number = Number(value)
    return Number.isInteger(number) && number > 0 ? number : null
}

const ACTIVE_STATUSES = new Set(['pending_confirmation', 'confirmed', 'en_route', 'in_progress'])

/** Há chance de conflito enquanto o atendimento está ativo e ainda não terminou. */
export const canStillConflict = (
    booking: { booking_status: string, scheduled_at: Date | string, duration_minutes?: number | string | null },
    now = Date.now(),
): boolean => {
    if (!ACTIVE_STATUSES.has(booking.booking_status)) return false
    const duration = positiveInt(booking.duration_minutes)
    const start = new Date(booking.scheduled_at).getTime()
    return duration != null && Number.isFinite(start) && start + duration * 60000 > now
}

export const readScheduleWarnings = async (
    providerId: string,
    targets: ScheduleWarningTarget[],
    client?: PoolClient,
): Promise<Map<string, BookingScheduleWarning[]>> => {
    const found = new Map<string, BookingScheduleWarning[]>()
    if (!targets.length) return found
    const routine = await readWeeklyAvailability(providerId, client)
    const gap = routine.travel_gap_minutes ?? 0
    const occupancyByDate = new Map<string, OccupiedInterval[]>()
    for (const target of targets) {
        found.set(target.id, [])
        // Sem duração gravada (pedidos antigos), não há bloco para comparar.
        const duration = positiveInt(target.duration_minutes)
        const parts = saoPauloParts(new Date(target.scheduled_at))
        if (duration == null || !parts) continue
        let occupancy = occupancyByDate.get(parts.date)
        if (!occupancy) {
            occupancy = await readAgendaOccupancy(providerId, parts.date, client)
            occupancyByDate.set(parts.date, occupancy)
        }
        const origin = new Date(`${parts.date}T00:00:00-03:00`).getTime()
        const warnings = scheduleWarnings({
            target: { start: parts.minutes, end: parts.minutes + duration, travelMinutes: positiveInt(target.travel_minutes) },
            travelGapMinutes: gap,
            occupied: occupancy.filter(interval => interval.bookingId !== target.id),
        })
        found.set(target.id, warnings.map(warning => warning.kind === 'travel'
            ? { kind: 'travel', other_starts_at: new Date(origin + warning.otherStart * 60000).toISOString() }
            : { kind: 'daily_cap', load_minutes: warning.loadMinutes, cap_minutes: warning.capMinutes }))
    }
    return found
}

export const readBookingScheduleWarnings = async (
    booking: ScheduleWarningTarget & { provider_service_id: string },
    client?: PoolClient,
): Promise<BookingScheduleWarning[]> => {
    const owner = await execute<{ provider_id: string }>(client, sql`
        SELECT ${providerServices.provider_id} AS provider_id
        FROM ${providerServices} WHERE ${providerServices.id} = ${booking.provider_service_id}
    `)
    const providerId = owner.rows[0]?.provider_id
    if (!providerId) return []
    return (await readScheduleWarnings(providerId, [booking], client)).get(booking.id) ?? []
}
