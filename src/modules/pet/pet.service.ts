import { randomUUID } from 'crypto'
import { inArray } from 'drizzle-orm'
import { PoolClient } from 'pg'
import { col, execute, sql } from '../../shared/db/drizzle'
import { withTransaction } from '../../shared/db/transaction'
import { PET_CARE_KINDS, Pet, PetCare, PetCareItem, PetCareKind, SavePetInput, VaccinationStatus } from './pet.types'
import { petCareItems, pets } from './pet.table'

type PetRow = {
    id: string
    owner_id: string
    name: Pet['name']
    species: Pet['species']
    breed: string
    size: Pet['size']
    age_years: number
    photo_url: string | null
    photo_id: string | null
    weight_kg: string | number | null
    vaccination_status: string | null
    care_nothing_to_report: boolean
    created_at: Date
    updated_at: Date
}

type CareItemRow = { pet_id: string, kind: string, detail: string | null }

const petColumns = sql`
    ${pets.id}, ${pets.owner_id}, ${pets.name}, ${pets.species}, ${pets.breed}, ${pets.size},
    ${pets.age_years}, ${pets.photo_url}, ${pets.photo_id}, ${pets.weight_kg},
    ${pets.vaccination_status}, ${pets.care_nothing_to_report}, ${pets.created_at}, ${pets.updated_at}
`

const kindOrder = (kind: string) => {
    const index = PET_CARE_KINDS.indexOf(kind as PetCareKind)
    return index === -1 ? PET_CARE_KINDS.length : index
}

export const asVaccinationStatus = (value: string | null): VaccinationStatus | null =>
    value === 'up_to_date' || value === 'not_up_to_date' || value === 'unknown' ? value : null

/** Monta `care` no formato de leitura, com os itens na ordem da tabela de tipos. */
export const presentCare = (nothingToReport: boolean, rows: Array<Pick<CareItemRow, 'kind' | 'detail'>>): PetCare => ({
    nothing_to_report: Boolean(nothingToReport),
    items: rows
        .filter(row => PET_CARE_KINDS.includes(row.kind as PetCareKind))
        .sort((a, b) => kindOrder(a.kind) - kindOrder(b.kind))
        .map((row): PetCareItem => ({ kind: row.kind as PetCareKind, detail: row.detail })),
})

/** Itens de cuidado agrupados por pet. Usado pelas leituras do tutor e da ficha do profissional. */
export const loadCareItems = async (petIds: string[], client?: PoolClient): Promise<Map<string, CareItemRow[]>> => {
    const grouped = new Map<string, CareItemRow[]>()
    if (!petIds.length) return grouped
    const result = await execute<CareItemRow>(client, sql`
        SELECT ${petCareItems.pet_id}, ${petCareItems.kind}, ${petCareItems.detail}
        FROM ${petCareItems}
        WHERE ${inArray(petCareItems.pet_id, petIds)}
    `)
    for (const row of result.rows) {
        const list = grouped.get(row.pet_id) ?? []
        list.push(row)
        grouped.set(row.pet_id, list)
    }
    return grouped
}

const present = (row: PetRow, items: CareItemRow[] = []): Pet => {
    const weight = row.weight_kg == null || row.weight_kg === '' ? null : Number(row.weight_kg)
    return {
        id: row.id,
        owner_id: row.owner_id,
        name: row.name,
        species: row.species,
        breed: row.breed,
        size: row.size,
        age_years: row.age_years,
        photo_url: row.photo_url,
        photo_id: row.photo_id,
        has_photo: Boolean(row.photo_id || row.photo_url?.trim()),
        weight_kg: weight != null && Number.isFinite(weight) ? weight : null,
        vaccination_status: asVaccinationStatus(row.vaccination_status),
        care: presentCare(row.care_nothing_to_report, items),
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

const presentRows = async (rows: PetRow[], client?: PoolClient): Promise<Pet[]> => {
    const items = await loadCareItems(rows.map(row => row.id), client)
    return rows.map(row => present(row, items.get(row.id)))
}

const replaceCareItems = async (client: PoolClient, petId: string, care: PetCare) => {
    await execute(client, sql`DELETE FROM ${petCareItems} WHERE ${petCareItems.pet_id} = ${petId}`)
    for (const item of care.items) {
        await execute(client, sql`
            INSERT INTO ${petCareItems} (pet_id, kind, detail)
            VALUES (${petId}, ${item.kind}, ${item.detail})
        `)
    }
}

export const petHasPhoto = (pet: Pick<Pet, 'has_photo' | 'photo_url' | 'photo_id'>) =>
    pet.has_photo || Boolean(pet.photo_id || pet.photo_url?.trim())

export const insertPet = async (ownerId: string, input: SavePetInput): Promise<Pet | null> => {
    const photoId = input.photo ? randomUUID() : null
    const care = input.care
    return withTransaction(async client => {
        const result = await execute<PetRow>(client, sql`
            INSERT INTO ${pets} (
                owner_id, name, species, breed, size, age_years, weight_kg,
                photo, photo_mime, photo_id, vaccination_status, care_nothing_to_report
            )
            VALUES (
                ${ownerId}, ${input.name}, ${input.species}, ${input.breed}, ${input.size}, ${input.age_years}, ${input.weight_kg},
                ${input.photo?.bytes ?? null}, ${input.photo?.mime_type ?? null}, ${photoId},
                ${input.vaccination_status}, ${care.nothing_to_report}
            )
            RETURNING ${petColumns}
        `)
        const row = result.rows[0]
        if (!row) return null
        await replaceCareItems(client, row.id, care)
        return (await presentRows([row], client))[0] ?? null
    })
}

export const listPetsByOwner = async (ownerId: string): Promise<Pet[]> => {
    const result = await execute<PetRow>(undefined, sql`
        SELECT ${petColumns} FROM ${pets}
        WHERE ${pets.owner_id} = ${ownerId}
        ORDER BY ${pets.created_at} DESC, ${pets.name} ASC
    `)
    return presentRows(result.rows)
}

export const findPetForOwner = async (petId: string, ownerId: string, client?: PoolClient, lock = false): Promise<Pet | null> => {
    const share = lock && client ? sql` FOR SHARE` : sql``
    const result = await execute<PetRow>(client, sql`
        SELECT ${petColumns} FROM ${pets}
        WHERE ${pets.id} = ${petId} AND ${pets.owner_id} = ${ownerId}${share}
    `)
    return (await presentRows(result.rows, client))[0] ?? null
}

/**
 * O PATCH grava o formulário inteiro: os itens e a marcação "Nada a informar" são substituídos na mesma
 * transação. `care` ausente grava sem itens e sem marcação (README do 054, AC-03; diverge do BACKEND.md).
 */
export const updatePetForOwner = async (petId: string, ownerId: string, input: SavePetInput): Promise<Pet | null> => {
    const photoId = input.photo ? randomUUID() : null
    const care = input.care
    return withTransaction(async client => {
        const result = await execute<PetRow>(client, sql`
            UPDATE ${pets}
            SET ${col(pets.name)} = ${input.name},
                ${col(pets.species)} = ${input.species},
                ${col(pets.breed)} = ${input.breed},
                ${col(pets.size)} = ${input.size},
                ${col(pets.age_years)} = ${input.age_years},
                ${col(pets.weight_kg)} = ${input.weight_kg},
                ${col(pets.photo)} = COALESCE(${input.photo?.bytes ?? null}, ${pets.photo}),
                ${col(pets.photo_mime)} = COALESCE(${input.photo?.mime_type ?? null}, ${pets.photo_mime}),
                ${col(pets.photo_id)} = COALESCE(${photoId}, ${pets.photo_id}),
                ${col(pets.vaccination_status)} = ${input.vaccination_status},
                ${col(pets.care_nothing_to_report)} = ${care.nothing_to_report},
                ${col(pets.updated_at)} = NOW()
            WHERE ${pets.id} = ${petId} AND ${pets.owner_id} = ${ownerId}
            RETURNING ${petColumns}
        `)
        const row = result.rows[0]
        if (!row) return null
        await replaceCareItems(client, row.id, care)
        return (await presentRows([row], client))[0] ?? null
    })
}

export const readPetPhotoForOwner = async (petId: string, ownerId: string): Promise<{ mimeType: string, content: Buffer } | null> => {
    const result = await execute<{ photo: Buffer | null, photo_mime: string | null }>(undefined, sql`
        SELECT ${pets.photo} AS photo, ${pets.photo_mime} AS photo_mime
        FROM ${pets}
        WHERE ${pets.id} = ${petId} AND ${pets.owner_id} = ${ownerId}
    `)
    const row = result.rows[0]
    if (!row?.photo || !row.photo_mime) return null
    return { mimeType: row.photo_mime, content: Buffer.isBuffer(row.photo) ? row.photo : Buffer.from(row.photo) }
}
