import { PoolClient } from 'pg'
import { execute, sql } from '../../shared/db/drizzle'
import { locatePlace } from './place.service'
import { providerServiceAreas, providerServices, providers } from './provider.table'
import { AreaKind, AreaMode, AreaRule, AreaStatus, Place, UNKNOWN_PLACE, evaluateArea, placeKey } from './service-area'
import { Coordinates, distanceKm } from './travel-estimate'

export type ServiceAreaInput = {
    kind: AreaKind
    mode: AreaMode
    name: string
    city: string
    state: string
}

export type ServiceAreaItem = ServiceAreaInput & { id: string }

export const readServiceAreas = async (providerId: string, client?: PoolClient): Promise<ServiceAreaItem[]> => {
    const result = await execute<ServiceAreaItem>(client, sql`
        SELECT id, kind, mode, name, city, state
        FROM ${providerServiceAreas}
        WHERE ${providerServiceAreas.provider_id} = ${providerId}
        ORDER BY kind ASC, state ASC, city_key ASC, name_key ASC
    `)
    return result.rows
}

/** Substitui a lista inteira. Item repetido no corpo é gravado uma vez. */
export const replaceServiceAreas = async (providerId: string, items: ServiceAreaInput[], client: PoolClient): Promise<void> => {
    await execute(client, sql`DELETE FROM ${providerServiceAreas} WHERE ${providerServiceAreas.provider_id} = ${providerId}`)
    if (!items.length) return
    const rows = items.map(item => {
        // Em cidade inteira, o nome do item é a própria cidade.
        const name = item.kind === 'city' ? item.city : item.name
        return sql`(${providerId}, ${item.kind}, ${item.mode}, ${name}, ${item.city}, ${item.state}, ${placeKey(name)}, ${placeKey(item.city)})`
    })
    await execute(client, sql`
        INSERT INTO ${providerServiceAreas} (provider_id, kind, mode, name, city, state, name_key, city_key)
        VALUES ${sql.join(rows, sql`, `)}
        ON CONFLICT DO NOTHING
    `)
}

type AreaRow = {
    id: string
    base_latitude: string | null
    base_longitude: string | null
    radius_enabled: boolean
    radius_km: string | null
    areas: AreaRule[]
}

const selectAreas = sql`
    SELECT ${providers.id} AS id,
           ${providers.base_latitude} AS base_latitude,
           ${providers.base_longitude} AS base_longitude,
           ${providers.radius_enabled} AS radius_enabled,
           ${providers.radius_km} AS radius_km,
           COALESCE((
               SELECT json_agg(json_build_object(
                   'kind', a.kind, 'mode', a.mode, 'name_key', a.name_key, 'city_key', a.city_key, 'state', a.state
               ))
               FROM ${providerServiceAreas} a WHERE a.provider_id = ${providers.id}
           ), '[]'::json) AS areas
    FROM ${providers}
`

const statusOf = (row: AreaRow, customer: Coordinates, place: Place): AreaStatus => {
    const base = row.base_latitude == null || row.base_longitude == null
        ? null
        : { latitude: Number(row.base_latitude), longitude: Number(row.base_longitude) }
    return evaluateArea({
        radius_enabled: row.radius_enabled,
        radius_km: row.radius_km == null ? null : Number(row.radius_km),
        areas: row.areas,
    }, base ? distanceKm(base, customer) : null, place)
}

/**
 * Profissionais cuja área cobre o endereço. O lugar só é geocodificado quando alguém tem bairro ou cidade
 * na lista; só com raio, a distância basta e a cota do geocodificador fica intacta.
 */
export const listProvidersServing = async (customer: Coordinates, locate: () => Promise<Place>): Promise<string[]> => {
    const { rows } = await execute<AreaRow>(undefined, sql`
        ${selectAreas}
        INNER JOIN users ON users.id = ${providers.user_id}
        WHERE ${providers.base_latitude} IS NOT NULL AND ${providers.base_longitude} IS NOT NULL
          -- Quem a busca não mostra (065, 076, sem oferta) também não gasta consulta ao mapa.
          AND ${providers.is_verified} IS TRUE
          AND users.suspended_at IS NULL
          AND EXISTS (
              SELECT 1 FROM ${providerServices}
              WHERE ${providerServices.provider_id} = ${providers.id} AND ${providerServices.is_active}
          )
    `)
    const place = rows.some(row => row.areas.length > 0) ? await locate() : UNKNOWN_PLACE
    return rows.filter(row => statusOf(row, customer, place) === 'inside').map(row => row.id)
}

/**
 * Roda antes da transação do pedido: a chamada externa não pode segurar a trava da agenda.
 * Pet de outro tutor ou de espécie não atendida, oferta inativa e profissional não aprovado serão recusados depois,
 * então não consultam o mapa.
 */
export const locateBookingPlace = async (
    request: { providerServiceId: string, petId: string, customerId: string },
    customer: Coordinates | null,
): Promise<Place> => {
    if (!customer) return UNKNOWN_PLACE
    const listed = await execute(undefined, sql`
        SELECT 1 FROM ${providerServiceAreas} a
        JOIN ${providerServices} ON ${providerServices.provider_id} = a.provider_id
        JOIN ${providers} ON ${providers.id} = a.provider_id
        JOIN pets ON pets.id = ${request.petId} AND pets.owner_id = ${request.customerId}
        WHERE ${providerServices.id} = ${request.providerServiceId}
          AND ${providerServices.is_active}
          AND pets.species::text = ANY(${providerServices.species})
          AND ${providers.is_verified} IS TRUE
        LIMIT 1
    `)
    return listed.rowCount ? locatePlace(customer.latitude, customer.longitude) : UNKNOWN_PLACE
}

/** Situação gravada no pedido. Nula quando o profissional ainda não configurou nenhuma área. */
export const readAreaStatus = async (
    providerId: string,
    customer: Coordinates | null,
    place: Place,
    client?: PoolClient,
): Promise<AreaStatus | null> => {
    const { rows } = await execute<AreaRow>(client, sql`${selectAreas} WHERE ${providers.id} = ${providerId}`)
    const row = rows[0]
    if (!row || (row.radius_km == null && row.areas.length === 0)) return null
    return customer ? statusOf(row, customer, place) : 'unknown'
}
