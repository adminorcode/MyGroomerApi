import { AppError } from '../../shared/errors'
import { col, execute, sql } from '../../shared/db/drizzle'
import { withTransaction } from '../../shared/db/transaction'
import { inBrazil, locateBaseAddress } from './base-geocoder'
import { locatePlace } from './place.service'
import { SaveServiceLocationInput } from './provider.schemas'
import { providers } from './provider.table'
import { ServiceAreaInput, ServiceAreaItem, readServiceAreas, replaceServiceAreas } from './service-area.service'
import { TravelFeeMode, isTravelFeeMode } from './travel-fee'

export type RadiusKm = 3 | 5 | 8 | 10
export type { TravelFeeMode } from './travel-fee'

export type ServiceLocation = {
    address: string | null
    postal_code: string | null
    complement: string | null
    latitude: number | null
    longitude: number | null
    label: string | null
    /** Desligado, `radius_km` guarda o último raio e não conta na busca. */
    radius_enabled: boolean
    radius_km: RadiusKm | null
    areas: ServiceAreaItem[]
    travel_fee_mode: TravelFeeMode | null
    travel_fee_fixed: number | null
    travel_fee_per_km: number | null
}

const radii = new Set<RadiusKm>([3, 5, 8, 10])


const asRadius = (value: unknown): RadiusKm | null => {
    if (value == null) return null
    const radius = Number(value)
    return radii.has(radius as RadiusKm) ? radius as RadiusKm : null
}

const asFeeMode = (value: unknown): TravelFeeMode | null =>
    isTravelFeeMode(value) ? value : null

const asMoney = (value: unknown): number | null => {
    if (value == null) return null
    const amount = Number(value)
    return Number.isFinite(amount) ? amount : null
}

const present = (row: {
    base_address: string | null
    base_postal_code: string | null
    base_complement: string | null
    base_latitude: string | number | null
    base_longitude: string | number | null
    radius_enabled: boolean
    radius_km: string | number | null
    travel_fee_mode: string | null
    travel_fee_fixed: string | number | null
    travel_fee_per_km: string | number | null
}, areas: ServiceAreaItem[]): ServiceLocation => {
    const address = row.base_address
    const postalCode = row.base_postal_code
    const latitude = row.base_latitude == null ? null : Number(row.base_latitude)
    const longitude = row.base_longitude == null ? null : Number(row.base_longitude)
    return {
        address,
        postal_code: postalCode,
        complement: row.base_complement,
        latitude,
        longitude,
        label: address && latitude != null && longitude != null ? address : null,
        radius_enabled: row.radius_enabled,
        radius_km: asRadius(row.radius_km),
        areas,
        travel_fee_mode: asFeeMode(row.travel_fee_mode),
        travel_fee_fixed: asMoney(row.travel_fee_fixed),
        travel_fee_per_km: asMoney(row.travel_fee_per_km),
    }
}

export const readServiceLocation = async (providerId: string): Promise<ServiceLocation> => {
    const result = await execute(undefined, sql`
        SELECT ${providers.base_address} AS base_address,
               ${providers.base_postal_code} AS base_postal_code,
               ${providers.base_complement} AS base_complement,
               ${providers.base_latitude} AS base_latitude,
               ${providers.base_longitude} AS base_longitude,
               ${providers.radius_enabled} AS radius_enabled,
               ${providers.radius_km} AS radius_km,
               ${providers.travel_fee_mode} AS travel_fee_mode,
               ${providers.travel_fee_fixed} AS travel_fee_fixed,
               ${providers.travel_fee_per_km} AS travel_fee_per_km
        FROM ${providers} WHERE ${providers.id} = ${providerId}
    `)
    if (!result.rows[0]) throw new AppError('Perfil do groomer não encontrado', 404)
    return present(result.rows[0] as Parameters<typeof present>[0], await readServiceAreas(providerId))
}

// Endereço e CEP iguais aos salvos: mantém o ponto já gravado em vez de
// geocodificar de novo (a nova busca pode falhar ou mover o ponto).
const savedPointFor = async (providerId: string, address: string, postalCode: string) => {
    const result = await execute(undefined, sql`
        SELECT ${providers.base_address} AS base_address,
               ${providers.base_postal_code} AS base_postal_code,
               ${providers.base_latitude} AS base_latitude,
               ${providers.base_longitude} AS base_longitude
        FROM ${providers} WHERE ${providers.id} = ${providerId}
    `)
    const row = result.rows[0] as {
        base_address: string | null
        base_postal_code: string | null
        base_latitude: string | number | null
        base_longitude: string | number | null
    } | undefined
    if (!row || row.base_latitude == null || row.base_longitude == null) return null
    if ((row.base_address ?? '').trim() !== address.trim()) return null
    if ((row.base_postal_code ?? null) !== postalCode) return null
    const latitude = Number(row.base_latitude)
    const longitude = Number(row.base_longitude)
    if (!inBrazil(latitude, longitude)) return null
    return { latitude, longitude, label: address.trim() }
}

export const writeServiceLocation = async (
    providerId: string,
    input: SaveServiceLocationInput,
): Promise<ServiceLocation> => {
    const postalCode = input.postal_code
    const pinned = input.latitude != null && input.longitude != null
        && inBrazil(input.latitude, input.longitude)
    const resolved = pinned
        ? { latitude: input.latitude as number, longitude: input.longitude as number, label: input.address.trim() }
        : await savedPointFor(providerId, input.address, postalCode)
            ?? await locateBaseAddress(input.address, postalCode)
    if (!resolved) throw new AppError('Não foi possível localizar este endereço.', 400)

    const complement = input.complement?.trim() ? input.complement.trim() : null
    const perKm = input.travel_fee_mode === 'per_km' ? input.travel_fee_per_km ?? null : null
    const fixed = input.travel_fee_mode === 'fixed' ? input.travel_fee_fixed ?? null : null
    // Bairro e cidade que o perfil público mostra no lugar do endereço. Sem resposta do mapa, um ponto novo
    // fica sem lugar; um ponto que não mudou conserva o lugar já gravado.
    const place = await locatePlace(resolved.latitude, resolved.longitude, { retry: true })
    const placeColumn = (column: typeof providers.base_city | typeof providers.base_district | typeof providers.base_state, value: string | null) => (
        place.city
            ? sql`${col(column)} = ${value}`
            : sql`${col(column)} = CASE
                WHEN ${providers.base_latitude} = ${resolved.latitude}::numeric AND ${providers.base_longitude} = ${resolved.longitude}::numeric
                THEN ${column} END`
    )
    return withTransaction(async client => {
        const result = await execute(client, sql`
            UPDATE ${providers} SET
                ${col(providers.base_address)} = ${input.address.trim()},
                ${col(providers.base_postal_code)} = ${postalCode},
                ${col(providers.base_complement)} = ${complement},
                ${col(providers.base_latitude)} = ${resolved.latitude},
                ${col(providers.base_longitude)} = ${resolved.longitude},
                ${placeColumn(providers.base_district, place.districts[0] ?? null)},
                ${placeColumn(providers.base_city, place.city)},
                ${placeColumn(providers.base_state, place.state)},
                ${col(providers.radius_enabled)} = COALESCE(${input.radius_enabled ?? null}::boolean, ${providers.radius_enabled}),
                ${col(providers.radius_km)} = COALESCE(${input.radius_km ?? null}::numeric, ${providers.radius_km}),
                ${col(providers.travel_fee_mode)} = ${input.travel_fee_mode},
                ${col(providers.travel_fee_fixed)} = ${fixed},
                ${col(providers.travel_fee_per_km)} = ${perKm}
             WHERE ${providers.id} = ${providerId}
             RETURNING base_address, base_postal_code, base_complement, base_latitude, base_longitude,
                       radius_enabled, radius_km, travel_fee_mode, travel_fee_fixed, travel_fee_per_km
        `)
        if (!result.rows[0]) throw new AppError('Perfil do groomer não encontrado', 404)
        if (input.areas) await replaceServiceAreas(providerId, input.areas as ServiceAreaInput[], client)
        return present(result.rows[0] as Parameters<typeof present>[0], await readServiceAreas(providerId, client))
    })
}
