import { logger } from '../../config/logger.config'
import { execute, sql } from '../../shared/db/drizzle'
import { placeFromPostalCode, reversePlace } from './base-geocoder'
import { geocodePlaceCache } from './provider.table'
import { Place, UNKNOWN_PLACE, placeKey } from './service-area'

const FRESH_DAYS = 90
// Sem isto, cada busca repetiria a consulta (e a espera) enquanto o mapa estiver fora, ou para sempre num ponto sem cidade.
const FAILURE_RETRY_MS = 60_000
const NO_CITY_RETRY_MS = 24 * 60 * 60_000
const MAX_UNKNOWN = 1000
const unknownUntil = new Map<string, number>()

const rememberUnknown = (key: string, ttlMs: number) => {
    unknownUntil.delete(key)
    if (unknownUntil.size >= MAX_UNKNOWN) unknownUntil.delete(unknownUntil.keys().next().value as string)
    unknownUntil.set(key, Date.now() + ttlMs)
}

const rounded = (value: number) => value.toFixed(4)

const readCache = async (latitude: string, longitude: string): Promise<Place | null> => {
    const found = await execute<{ districts: string[], city: string, state: string }>(undefined, sql`
        SELECT districts, city, state FROM ${geocodePlaceCache}
        WHERE ${geocodePlaceCache.latitude} = ${latitude}::numeric
          AND ${geocodePlaceCache.longitude} = ${longitude}::numeric
          AND ${geocodePlaceCache.created_at} > NOW() - make_interval(days => ${FRESH_DAYS}::int)
    `)
    return found.rows[0] ?? null
}

/**
 * Plano 038: bairro, cidade e UF de uma coordenada, pela mesma fonte das sugestões do profissional.
 * Nunca lança por causa do geocodificador: falha ou cota esgotada vira lugar desconhecido.
 * `retry` consulta de novo mesmo depois de uma falha recente (gravação do endereço-base).
 */
export const locatePlace = async (latitude: number, longitude: number, options: { retry?: boolean } = {}): Promise<Place> => {
    const lat = rounded(latitude)
    const lon = rounded(longitude)
    const cached = await readCache(lat, lon)
    if (cached) return cached
    const key = `${lat},${lon}`
    if (!options.retry && (unknownUntil.get(key) ?? 0) > Date.now()) return UNKNOWN_PLACE
    let place: Place | null = null
    try {
        place = await reversePlace(latitude, longitude)
    } catch (error) {
        logger.warn('reverse geocoding failed; place treated as unknown', { error })
        rememberUnknown(key, FAILURE_RETRY_MS)
        return UNKNOWN_PLACE
    }
    if (!place?.city || !place.state) {
        rememberUnknown(key, NO_CITY_RETRY_MS)
        return UNKNOWN_PLACE
    }
    unknownUntil.delete(key)
    await execute(undefined, sql`
        INSERT INTO ${geocodePlaceCache} (latitude, longitude, districts, city, state)
        VALUES (
            ${lat}::numeric, ${lon}::numeric,
            ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(place.districts)}::jsonb)),
            ${place.city}, ${place.state}
        )
        ON CONFLICT (latitude, longitude) DO UPDATE SET
            districts = EXCLUDED.districts, city = EXCLUDED.city, state = EXCLUDED.state, created_at = NOW()
    `)
    return place
}

/**
 * Endereço digitado sem coordenadas: soma o bairro do CEP (ViaCEP), quando houver, ao do mapa.
 * As duas fontes podem dar nomes diferentes ao mesmo bairro, e a exclusão precisa valer com qualquer um.
 */
export const locateTypedPlace = async (address: string, latitude: number, longitude: number): Promise<Place> => {
    const place = await locatePlace(latitude, longitude)
    const cep = address.match(/\b(\d{5})-?(\d{3})\b/)
    if (!cep) return place
    let postal: Place | null = null
    try {
        postal = await placeFromPostalCode(`${cep[1]}${cep[2]}`)
    } catch (error) {
        logger.warn('postal code lookup failed; using only the map place', { error })
    }
    if (!postal?.city) return place
    if (!place.city) return postal
    const sameCity = placeKey(place.city) === placeKey(postal.city) && place.state === postal.state
    return sameCity ? { ...place, districts: [...place.districts, ...postal.districts] } : place
}
