import { sql } from 'drizzle-orm'
import { check, index, integer, numeric, pgEnum, pgTable, smallint, text, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core'
import { timestamptz } from '../../shared/db/columns'

export const bookingStatus = pgEnum('booking_status_type', [
    'pending_payment',
    'pending_confirmation',
    'confirmed',
    'en_route',
    'cancelled',
    'in_progress',
    'completed',
])

export const bookings = pgTable('bookings', {
    id: uuid('id').primaryKey().defaultRandom(),
    customer_id: uuid('customer_id'),
    provider_service_id: uuid('provider_service_id'),
    scheduled_at: timestamptz('scheduled_at'),
    booking_status: bookingStatus('booking_status'),
    customer_location: varchar('customer_location'),
    customer_latitude: numeric('customer_latitude'),
    customer_longitude: numeric('customer_longitude'),
    created_at: timestamptz('created_at').defaultNow(),
    updated_at: timestamptz('updated_at').defaultNow(),
    completed_at: timestamptz('completed_at'),
    pet_id: uuid('pet_id'),
    duration_minutes: integer('duration_minutes'),
    service_price: numeric('service_price'),
    provider_rejected_at: timestamptz('provider_rejected_at'),
    tutor_products: text('tutor_products'),
    travel_minutes: smallint('travel_minutes'),
    travel_fee_mode: varchar('travel_fee_mode', { length: 20 }),
    travel_fee_amount: numeric('travel_fee_amount', { precision: 10, scale: 2 }),
    travel_fee_per_km: numeric('travel_fee_per_km', { precision: 10, scale: 2 }),
    travel_round_trip_km: numeric('travel_round_trip_km', { precision: 6, scale: 1 }),
    // Plano 038: situação do endereço no envio; só o profissional lê.
    area_status: varchar('area_status', { length: 10 }),
}, (table) => [
    index('bookings_customer_idx').on(table.customer_id, table.created_at),
    index('bookings_provider_service_idx').on(table.provider_service_id),
    index('bookings_offer_schedule_idx').on(table.provider_service_id, table.scheduled_at).where(sql`${table.booking_status} IS DISTINCT FROM 'cancelled'`),
    uniqueIndex('bookings_open_request_idx').on(table.customer_id, table.pet_id, table.provider_service_id, table.scheduled_at).where(sql`${table.booking_status} IS DISTINCT FROM 'cancelled'`),
    check('bookings_duration_minutes_check', sql`${table.duration_minutes} BETWEEN 1 AND 600`),
    check('bookings_service_price_check', sql`${table.service_price} >= 0`),
    check('bookings_travel_minutes_check', sql`${table.travel_minutes} IS NULL OR ${table.travel_minutes} BETWEEN 1 AND 240`),
    check('bookings_travel_fee_check', sql`(${table.travel_fee_mode} IS NULL AND ${table.travel_fee_amount} IS NULL AND ${table.travel_fee_per_km} IS NULL AND ${table.travel_round_trip_km} IS NULL) OR (${table.travel_fee_mode} = 'included' AND ${table.travel_fee_amount} = 0 AND ${table.travel_fee_per_km} IS NULL AND ${table.travel_round_trip_km} IS NULL) OR (${table.travel_fee_mode} = 'fixed' AND ${table.travel_fee_amount} > 0 AND ${table.travel_fee_per_km} IS NULL AND ${table.travel_round_trip_km} IS NULL) OR (${table.travel_fee_mode} = 'per_km' AND ${table.travel_fee_per_km} > 0 AND (${table.travel_fee_amount} IS NULL OR ${table.travel_fee_amount} >= 0) AND (${table.travel_round_trip_km} IS NULL OR ${table.travel_round_trip_km} >= 0) AND ((${table.travel_fee_amount} IS NULL) = (${table.travel_round_trip_km} IS NULL)))`),
    check('bookings_area_status_check', sql`${table.area_status} IS NULL OR ${table.area_status} IN ('inside', 'outside', 'unknown')`),
    check('bookings_tutor_products_check', sql`${table.tutor_products} IS NULL OR (btrim(${table.tutor_products}) <> '' AND char_length(${table.tutor_products}) <= 500)`),
])
