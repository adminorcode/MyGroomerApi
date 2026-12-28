import { sql } from 'drizzle-orm'
import { boolean, check, integer, numeric, pgEnum, pgTable, text, unique, uuid, varchar } from 'drizzle-orm/pg-core'
import { bytea, timestamptz } from '../../shared/db/columns'

export const petSpecies = pgEnum('pet_species', ['dog', 'cat', 'other'])
export const petSize = pgEnum('pet_size', ['small', 'medium', 'large'])

export const pets = pgTable('pets', {
    id: uuid('id').primaryKey().defaultRandom(),
    owner_id: uuid('owner_id').notNull(),
    name: varchar('name', { length: 60 }).notNull(),
    species: petSpecies('species').notNull(),
    breed: varchar('breed', { length: 80 }).notNull(),
    size: petSize('size'),
    age_years: integer('age_years').notNull(),
    photo_url: varchar('photo_url', { length: 2048 }),
    weight_kg: numeric('weight_kg', { precision: 6, scale: 2 }),
    photo: bytea('photo'),
    photo_mime: varchar('photo_mime', { length: 32 }),
    photo_id: uuid('photo_id'),
    vaccination_status: varchar('vaccination_status', { length: 16 }),
    care_nothing_to_report: boolean('care_nothing_to_report').default(false).notNull(),
    created_at: timestamptz('created_at').defaultNow().notNull(),
    updated_at: timestamptz('updated_at').defaultNow().notNull(),
}, (table) => [
    check('pets_age_years_check', sql`(${table.age_years} >= 0) AND (${table.age_years} <= 40)`),
    check('pets_name_not_blank', sql`(btrim(${table.name}) <> '')`),
    check('pets_breed_not_blank', sql`(btrim(${table.breed}) <> '')`),
    check('pets_weight_kg_check', sql`(${table.weight_kg} IS NULL) OR ((${table.weight_kg} > 0) AND (${table.weight_kg} <= 999.99))`),
    check('pets_vaccination_status_check', sql`(${table.vaccination_status} IS NULL) OR (${table.vaccination_status} IN ('up_to_date', 'not_up_to_date', 'unknown'))`),
    check('pets_size_by_species', sql`(${table.species} = 'cat') = (${table.size} IS NULL)`),
    check('pets_photo_pair', sql`((${table.photo} IS NULL) AND (${table.photo_mime} IS NULL) AND (${table.photo_id} IS NULL)) OR ((${table.photo} IS NOT NULL) AND (${table.photo_mime} IN ('image/jpeg', 'image/png')) AND (${table.photo_id} IS NOT NULL))`),
])

export const petCareItems = pgTable('pet_care_items', {
    id: uuid('id').primaryKey().defaultRandom(),
    pet_id: uuid('pet_id').notNull().references(() => pets.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 24 }).notNull(),
    detail: text('detail'),
    created_at: timestamptz('created_at').defaultNow().notNull(),
}, (table) => [
    check('pet_care_items_kind_check', sql`${table.kind} IN ('allergy', 'dryer_stress', 'stranger_agitation', 'medication', 'senior_special_care', 'other')`),
    check('pet_care_items_detail_not_blank', sql`(${table.detail} IS NULL) OR (btrim(${table.detail}) <> '')`),
    unique('pet_care_items_pet_kind_unique').on(table.pet_id, table.kind),
])
