import { execute, sql } from '../../shared/db/drizzle'
import { providerServices } from './provider.table'
import { canStillConflict, readScheduleWarnings } from './schedule-warnings.service'
import { ProviderRequestsQuery } from './requests.schemas'
import { AreaStatus } from './service-area'

const TIMEZONE = 'America/Sao_Paulo'

const requestFilters = {
    pending: sql`b.booking_status = 'pending_confirmation'`,
    accepted: sql`b.booking_status = 'confirmed'`,
    rejected: sql`b.provider_rejected_at IS NOT NULL`,
    all: sql`(b.booking_status IN ('pending_confirmation', 'confirmed') OR b.provider_rejected_at IS NOT NULL)`,
} as const

type RequestRow = {
    id: string
    group: 'pending' | 'accepted' | 'rejected'
    booking_status: string
    pet_name: string | null
    customer_name: string | null
    service_name: string | null
    scheduled_at: Date | string
    customer_location: string | null
    price: string | number | null
    pet_weight_kg: string | number | null
    pet_photo_url: string | null
    pet_photo_id: string | null
    pet_has_stored_photo: boolean | null
    tutor_products: string | null
    duration_minutes: number | null
    travel_minutes: number | null
    travel_fee_mode: 'included' | 'fixed' | 'per_km' | null
    travel_fee_amount: string | number | null
    travel_fee_per_km: string | number | null
    travel_round_trip_km: string | number | null
    total_price: string | number | null
    area_status: AreaStatus | null
}

const asNumberOrNull = (value: string | number | null): number | null => {
    if (value == null || value === '') return null
    const price = Number(value)
    return Number.isFinite(price) ? price : null
}

export const listProviderRequests = async (providerId: string, query: ProviderRequestsQuery) => {
    const offset = (query.page - 1) * query.limit
    const filter = requestFilters[query.group]
    const [rows, count] = await Promise.all([
        execute<RequestRow>(undefined, sql`
            SELECT
                b.id,
                CASE
                    WHEN b.provider_rejected_at IS NOT NULL THEN 'rejected'
                    WHEN b.booking_status = 'confirmed' THEN 'accepted'
                    ELSE 'pending'
                END AS "group",
                b.booking_status,
                pets.name AS pet_name,
                users.name AS customer_name,
                COALESCE(NULLIF(btrim(${providerServices.custom_name}), ''), services.name) AS service_name,
                b.scheduled_at,
                b.customer_location,
                COALESCE(b.service_price, ${providerServices.price}) AS price,
                pets.weight_kg AS pet_weight_kg,
                pets.photo_url AS pet_photo_url,
                pets.photo_id AS pet_photo_id,
                (pets.photo_id IS NOT NULL) AS pet_has_stored_photo,
                b.tutor_products,
                b.duration_minutes,
                b.travel_minutes::int AS travel_minutes,
                b.travel_fee_mode,
                b.travel_fee_amount,
                b.travel_fee_per_km,
                b.travel_round_trip_km,
                b.area_status,
                -- Plano 059: serviço + deslocamento gravados; sem taxa gravada, o serviço; por km a combinar, null.
                CASE
                    WHEN b.travel_fee_mode IS NULL THEN COALESCE(b.service_price, ${providerServices.price})
                    WHEN b.travel_fee_amount IS NULL THEN NULL
                    ELSE COALESCE(b.service_price, ${providerServices.price}) + b.travel_fee_amount
                END AS total_price
             FROM bookings b
             JOIN ${providerServices} ON provider_services.id = b.provider_service_id
             LEFT JOIN services ON services.id = provider_services.service_id
             LEFT JOIN pets ON pets.id = b.pet_id
             LEFT JOIN users ON users.id = b.customer_id
             WHERE provider_services.provider_id = ${providerId}
               AND ${filter}
             ORDER BY b.scheduled_at ASC, b.id ASC
             LIMIT ${query.limit} OFFSET ${offset}
        `),
        execute<{ count: number }>(undefined, sql`
            SELECT COUNT(*)::int AS count
            FROM bookings b
            JOIN ${providerServices} ON provider_services.id = b.provider_service_id
            WHERE provider_services.provider_id = ${providerId}
              AND b.booking_status = 'pending_confirmation'
              AND (b.created_at AT TIME ZONE ${TIMEZONE})::date
                  = (NOW() AT TIME ZONE ${TIMEZONE})::date
        `),
    ])
    // Plano 036: aviso de possível conflito enquanto o atendimento ainda pode conflitar.
    const warnings = await readScheduleWarnings(providerId, rows.rows.filter(row => canStillConflict(row)))

    return {
        timezone: TIMEZONE,
        group: query.group,
        page: query.page,
        limit: query.limit,
        pending_today_count: Number(count.rows[0]?.count ?? 0),
        requests: rows.rows.map(row => ({
            id: row.id,
            group: row.group,
            booking_status: row.booking_status,
            pet_name: row.pet_name,
            customer_name: row.customer_name,
            service_name: row.service_name,
            scheduled_at: new Date(row.scheduled_at).toISOString(),
            customer_location: row.customer_location,
            price: asNumberOrNull(row.price),
            travel_fee_mode: row.travel_fee_mode,
            travel_fee_amount: asNumberOrNull(row.travel_fee_amount),
            travel_fee_per_km: asNumberOrNull(row.travel_fee_per_km),
            travel_round_trip_km: asNumberOrNull(row.travel_round_trip_km),
            total_price: asNumberOrNull(row.total_price),
            pet_weight_kg: row.pet_weight_kg == null || row.pet_weight_kg === '' ? null : Number(row.pet_weight_kg),
            pet_photo_url: row.pet_photo_url,
            pet_photo_id: row.pet_photo_id,
            pet_has_stored_photo: row.pet_has_stored_photo === true,
            tutor_products: row.tutor_products,
            schedule_warnings: warnings.get(row.id) ?? [],
            // Plano 038: situação do endereço no envio do pedido.
            area_status: row.area_status,
        })),
    }
}
