import { jsonb, pgTable, text, uuid, varchar } from 'drizzle-orm/pg-core'
import { timestamptz } from '../../shared/db/columns'

/** Migration 029. Só INSERT: um gatilho recusa UPDATE e DELETE de linha (AC-05). */
export const adminAuditLog = pgTable('admin_audit_log', {
    id: uuid('id').primaryKey().defaultRandom(),
    actor_id: uuid('actor_id'),
    actor_name: text('actor_name').notNull(),
    action: text('action').notNull(),
    target_type: text('target_type').notNull(),
    target_id: text('target_id').notNull(),
    reason: text('reason'),
    changes: jsonb('changes'),
    kind: varchar('kind', { length: 5 }).notNull().default('write'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
})
