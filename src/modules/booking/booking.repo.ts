import { PoolClient } from 'pg'
import { logger } from '../../config/logger.config'
import { col, execute, sql } from '../../shared/db/drizzle'
import { Booking, BookingStatus, CreateBookingInput } from './booking.types'
import { bookings } from './booking.table'
import type { AreaStatus } from '../provider/service-area'
import { QueryType } from '../../types/pagination.types'

const serviceNameSql = `COALESCE(NULLIF(btrim(provider_services.custom_name), ''), services.name)`

const numberOrNull = <T>(value: T) => (value == null ? value : Number(value))

/**
 * Plano 038: `area_status` é só do profissional. As leituras de `bookings.*` saem sem ele, para nenhuma
 * resposta ao tutor o levar por engano; quem pode ver usa `readBookingAreaStatus`.
 */
const withoutAreaStatus = (row: Booking): Booking => {
    const { area_status: _private, ...visible } = row as Booking & { area_status?: unknown }
    return visible
}

const normalizeBookingRow = (row: Booking | undefined): Booking | null => {
    if (!row) return null
    const phone = typeof row.customer_phone === 'string' ? row.customer_phone.trim() : row.customer_phone
    return {
        ...normalizeMoneyColumns(row),
        customer_phone: phone ? phone : null,
        duration_minutes: row.duration_minutes == null ? row.duration_minutes : Number(row.duration_minutes),
    }
}

/** Plano 059: o pg devolve `numeric` como texto; a taxa e o total saem como número. */
function normalizeMoneyColumns(row: Booking): Booking {
    return {
        ...withoutAreaStatus(row),
        price: numberOrNull(row.price),
        service_price: numberOrNull(row.service_price),
        travel_fee_amount: numberOrNull(row.travel_fee_amount),
        travel_fee_per_km: numberOrNull(row.travel_fee_per_km),
        travel_round_trip_km: numberOrNull(row.travel_round_trip_km),
        total_price: numberOrNull(row.total_price),
    } as Booking
}

/**
 * Serviço + deslocamento gravados. Sem taxa gravada (pedido anterior ao 059), o serviço;
 * por km a combinar, null.
 */
const totalPriceSql = sql`(CASE
            WHEN ${bookings.travel_fee_mode} IS NULL THEN COALESCE(${bookings.service_price}, provider_services.price)
            WHEN ${bookings.travel_fee_amount} IS NULL THEN NULL
            ELSE COALESCE(${bookings.service_price}, provider_services.price) + ${bookings.travel_fee_amount}
        END)::float`

const bookingDetailSelect = sql`
        SELECT
            ${bookings}.*,
            users.name as customer_name,
            users.email as customer_email,
            users.phone_number as customer_phone,
            COALESCE(${bookings.service_price}, provider_services.price)::float AS price,
            ${totalPriceSql} AS total_price,
            ${sql.raw(serviceNameSql)} as service_name,
            provider_users.name as provider_name,
            provider_users.id as provider_user_id,
            reviews.id as review_id,
            pets.name AS pet_name,
            pets.species AS pet_species,
            pets.breed AS pet_breed,
            pets.size AS pet_size,
            pets.age_years AS pet_age_years,
            (SELECT pci.detail FROM pet_care_items pci WHERE pci.pet_id = pets.id AND pci.kind = 'other') AS pet_notes
        FROM ${bookings}
        LEFT JOIN pets ON ${bookings.pet_id} = pets.id
        LEFT JOIN users ON ${bookings.customer_id} = users.id
        LEFT JOIN provider_services ON ${bookings.provider_service_id} = provider_services.id
        LEFT JOIN services ON provider_services.service_id = services.id
        LEFT JOIN providers ON provider_services.provider_id = providers.id
        LEFT JOIN users AS provider_users ON providers.user_id = provider_users.id
        LEFT JOIN reviews ON reviews.booking_id = ${bookings.id}
`

export const insertBooking = async (
    bookingId: string,
    bookingInput: CreateBookingInput,
    initialStatus: BookingStatus,
    client?: PoolClient,
): Promise<Booking | null> => {
    const result = await execute<Booking>(client, sql`
        INSERT INTO ${bookings} (
            id, customer_id, pet_id, provider_service_id, scheduled_at, customer_location, booking_status,
            customer_latitude, customer_longitude, duration_minutes, service_price, tutor_products, travel_minutes,
            travel_fee_mode, travel_fee_amount, travel_fee_per_km, travel_round_trip_km, area_status
        )
        VALUES (
            ${bookingId}, ${bookingInput.customer_id}, ${bookingInput.pet_id}, ${bookingInput.provider_service_id},
            ${bookingInput.scheduled_at}, ${bookingInput.customer_location}, ${initialStatus},
            ${bookingInput.customer_latitude ?? null}, ${bookingInput.customer_longitude ?? null},
            ${bookingInput.duration_minutes ?? null}, ${bookingInput.service_price ?? null},
            ${bookingInput.tutor_products ?? null}, ${bookingInput.travel_minutes ?? null},
            ${bookingInput.travel_fee_mode ?? null}, ${bookingInput.travel_fee_amount ?? null},
            ${bookingInput.travel_fee_per_km ?? null}, ${bookingInput.travel_round_trip_km ?? null},
            ${bookingInput.area_status ?? null}
        )
        RETURNING *
    `)
    return result.rows[0] ? withoutAreaStatus(result.rows[0]) : null
}

export const findBookingById = async (bookingId: string, client?: PoolClient): Promise<Booking | null> => {
    const result = await execute<Booking>(client, sql`${bookingDetailSelect} WHERE ${bookings.id} = ${bookingId}`)
    return normalizeBookingRow(result.rows[0])
}

export const readBookingAreaStatus = async (bookingId: string): Promise<AreaStatus | null> => {
    const result = await execute<{ area_status: AreaStatus | null }>(undefined, sql`
        SELECT ${bookings.area_status} AS area_status FROM ${bookings} WHERE ${bookings.id} = ${bookingId}
    `)
    return result.rows[0]?.area_status ?? null
}

export const findOpenBookingRequest = async (
    customerId: string,
    petId: string,
    providerUserId: string,
    scheduledAt: string,
    client?: PoolClient,
): Promise<Booking | null> => {
    const result = await execute<Booking>(client, sql`
        ${bookingDetailSelect}
        WHERE ${bookings.customer_id} = ${customerId}
          AND ${bookings.pet_id} = ${petId}
          AND provider_users.id = ${providerUserId}
          AND ${bookings.scheduled_at} = ${scheduledAt}::timestamptz
          AND ${bookings.booking_status} IS DISTINCT FROM ${BookingStatus.CANCELLED}
        ORDER BY ${bookings.created_at} ASC
        LIMIT 1
    `)
    return normalizeBookingRow(result.rows[0])
}

export const fetchBookings = async (
    query: QueryType,
    customer_id?: string,
    provider_user_id?: string,
    status?: BookingStatus,
    client?: PoolClient,
): Promise<Booking[] | null> => {
    const conditions = []
    if (customer_id) conditions.push(sql`${bookings.customer_id} = ${customer_id}`)
    if (provider_user_id) conditions.push(sql`provider_users.id = ${provider_user_id}`)
    if (status) conditions.push(sql`${bookings.booking_status} = ${status}`)
    const whereClause = conditions.length > 0 ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``
    const page = query?.page || 1
    const limit = query?.limit || 10
    const offset = (page - 1) * limit
    const result = await execute<Booking>(client, sql`
        SELECT
            ${bookings}.*,
            services.name AS service_name,
            COALESCE(${bookings.service_price}, provider_services.price)::float AS price,
            ${totalPriceSql} AS total_price,
            provider_users.name AS provider_name,
            customer_users.name AS customer_name,
            pets.name AS pet_name,
            pets.species AS pet_species,
            pets.breed AS pet_breed,
            pets.size AS pet_size,
            pets.age_years AS pet_age_years,
            (SELECT pci.detail FROM pet_care_items pci WHERE pci.pet_id = pets.id AND pci.kind = 'other') AS pet_notes
        FROM ${bookings}
        LEFT JOIN pets ON ${bookings.pet_id} = pets.id
        LEFT JOIN provider_services ON ${bookings.provider_service_id} = provider_services.id
        LEFT JOIN services ON provider_services.service_id = services.id
        LEFT JOIN providers ON provider_services.provider_id = providers.id
        LEFT JOIN users AS provider_users ON providers.user_id = provider_users.id
        LEFT JOIN users AS customer_users ON ${bookings.customer_id} = customer_users.id
        ${whereClause}
        ORDER BY ${bookings.created_at} DESC
        LIMIT ${limit} OFFSET ${offset}
    `)
    return result.rows ? result.rows.map(normalizeMoneyColumns) : null
}

export const updateBookingStatus = async (
    bookingId: string,
    update: { booking_status: BookingStatus, mark_provider_rejected?: boolean },
    client?: PoolClient,
    expectedStatus?: BookingStatus,
): Promise<Booking | null> => {
    const expectedFilter = expectedStatus
        ? sql` AND ${bookings.booking_status} = ${expectedStatus}`
        : sql``
    const result = await execute<Booking>(client, sql`
        UPDATE ${bookings}
        SET ${col(bookings.booking_status)} = ${update.booking_status},
            ${col(bookings.updated_at)} = NOW(),
            ${col(bookings.completed_at)} = CASE WHEN ${update.booking_status} = 'completed' THEN NOW() ELSE ${bookings.completed_at} END,
            ${col(bookings.provider_rejected_at)} = CASE WHEN ${update.mark_provider_rejected === true} THEN NOW() ELSE ${bookings.provider_rejected_at} END
        WHERE ${bookings.id} = ${bookingId}${expectedFilter}
        RETURNING *
    `)
    return result.rows[0] ? withoutAreaStatus(result.rows[0]) : null
}

export const updateBookingSchedule = async (
    bookingId: string,
    scheduledAt: string,
    durationMinutes: number,
    client: PoolClient,
    expectedStatuses: BookingStatus[],
    travelMinutes: number | null = null,
): Promise<Booking | null> => {
    const statusFilter = sql.join(
        expectedStatuses.map(status => sql`${bookings.booking_status} = ${status}`),
        sql` OR `,
    )
    const result = await execute<Booking>(client, sql`
        UPDATE ${bookings}
        SET ${col(bookings.scheduled_at)} = ${scheduledAt}::timestamptz,
            ${col(bookings.duration_minutes)} = ${durationMinutes},
            ${col(bookings.travel_minutes)} = ${travelMinutes},
            ${col(bookings.updated_at)} = NOW()
        WHERE ${bookings.id} = ${bookingId}
          AND (${statusFilter})
        RETURNING *
    `)
    return result.rows[0] ? withoutAreaStatus(result.rows[0]) : null
}

export const lockBookingStatus = async (bookingId: string, client: PoolClient): Promise<BookingStatus | null> => {
    const result = await execute<{ booking_status: BookingStatus }>(client, sql`
        SELECT ${bookings.booking_status} AS booking_status
        FROM ${bookings}
        WHERE ${bookings.id} = ${bookingId}
        FOR UPDATE
    `)
    return result.rows[0]?.booking_status ?? null
}

export const moveBookingToPendingConfirmation = async (bookingId: string, client: PoolClient): Promise<Booking | null> => {
    const result = await execute<Booking>(client, sql`
        UPDATE ${bookings}
        SET ${col(bookings.booking_status)} = ${BookingStatus.PENDING_CONFIRMATION},
            ${col(bookings.updated_at)} = NOW()
        WHERE ${bookings.id} = ${bookingId}
          AND ${bookings.booking_status} = ${BookingStatus.PENDING_PAYMENT}
        RETURNING *
    `)
    return result.rows[0] ? withoutAreaStatus(result.rows[0]) : null
}

export const providerServiceHasBookings = async (providerServiceId: string, client?: PoolClient): Promise<boolean> => {
    const result = await execute(client, sql`
        SELECT 1 FROM ${bookings} WHERE ${bookings.provider_service_id} = ${providerServiceId} LIMIT 1
    `)
    return (result.rowCount ?? 0) > 0
}

export const isBookingProvider = async (bookingId: string, userId: string, client?: PoolClient): Promise<boolean> => {
    try {
        const result = await execute(client, sql`
            SELECT 1 FROM ${bookings}
            JOIN provider_services ON ${bookings.provider_service_id} = provider_services.id
            JOIN providers ON provider_services.provider_id = providers.id
            WHERE ${bookings.id} = ${bookingId} AND providers.user_id = ${userId}
        `)
        return (result.rowCount ?? 0) > 0
    } catch (error) {
        logger.error('booking ownership check error', { error })
        throw error
    }
}
