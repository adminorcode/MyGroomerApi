import { sql } from 'drizzle-orm'
import { check, integer, pgTable, text, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core'
import { timestamptz } from '../../shared/db/columns'

export const reviews = pgTable('reviews', {
    id: uuid('id').primaryKey().defaultRandom(),
    customer_id: uuid('customer_id'),
    provider_user_id: uuid('provider_user_id'),
    booking_id: uuid('booking_id'),
    rating: integer('rating'),
    comment: varchar('comment'),
    created_at: timestamptz('created_at').defaultNow(),
    updated_at: timestamptz('updated_at').defaultNow(),
    // 066 (D06, migração 033): moderação. A nota e o texto nunca mudam; só a situação.
    hidden_at: timestamptz('hidden_at'),
    hidden_reason: varchar('hidden_reason', { length: 20 }),
    hidden_note: text('hidden_note'),
    hidden_by: uuid('hidden_by'),
    restored_at: timestamptz('restored_at'),
    restore_reason: text('restore_reason'),
    restored_by: uuid('restored_by'),
    moderation_notice_status: varchar('moderation_notice_status', { length: 10 }),
    moderation_notice_recorded_at: timestamptz('moderation_notice_recorded_at'),
}, (table) => [
    uniqueIndex('reviews_booking_id_key').on(table.booking_id),
    check('reviews_rating_check', sql`(${table.rating} >= 1) AND (${table.rating} <= 5)`),
])
