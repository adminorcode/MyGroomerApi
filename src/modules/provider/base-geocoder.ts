import { execute, sql } from '../../shared/db/drizzle'
import { AppError } from '../../shared/errors'
import { addressKey, addressMatchesPostal, geocodeQuery, postalAddressLine, PostalPlace } from './postal-address'
import { geocodeCache } from './provider.table'
import { Place, placeKey, stateCode } from './service-area'

export type CoveragePoint = {
    latitude: number
    longitude: number
    label: string
}

const unavailable = () => new AppError('Geocodificação indisponível.', 503)

export const inBrazil = (latitude: number, longitude: number) =>
    latitude >= -34 && latitude <= 6 && longitude >= -74 && longitude <= -34

const fetchJson = async (url: string, headers?: HeadersInit, timeoutMs = 8000) => {
    try {
        return await fetch(url, {
            headers,
            signal: AbortSignal.timeout(timeoutMs),
        })
    } catch {
        throw unavailable()
    }
}

const readCache = async (postalCode: string, key: string) => {
    const result = await execute<{ latitude: string | number, longitude: string | number }>(undefined, sql`
        SELECT ${geocodeCache.latitude} AS latitude, ${geocodeCache.longitude} AS longitude
        FROM ${geocodeCache}
        WHERE ${geocodeCache.postal_code} = ${postalCode} AND ${geocodeCache.address_key} = ${key}
    `)
    return pointFrom(result.rows[0])
}

const readCacheByAddress = async (key: string) => {
    const result = await execute<{ latitude: string | number, longitude: string | number }>(undefined, sql`
        SELECT ${geocodeCache.latitude} AS latitude, ${geocodeCache.longitude} AS longitude
        FROM ${geocodeCache}
        WHERE ${geocodeCache.address_key} = ${key}
        LIMIT 1
    `)
    return pointFrom(result.rows[0])
}

const pointFrom = (row?: { latitude: string | number, longitude: string | number }) => {
    if (!row) return null
    return { latitude: Number(row.latitude), longitude: Number(row.longitude) }
}

const writeCache = async (postalCode: string, key: string, latitude: number, longitude: number) => {
    await execute(undefined, sql`
        INSERT INTO ${geocodeCache} (postal_code, address_key, latitude, longitude)
        VALUES (${postalCode}, ${key}, ${latitude}, ${longitude})
        ON CONFLICT (postal_code, address_key) DO UPDATE SET
            latitude = EXCLUDED.latitude,
            longitude = EXCLUDED.longitude
    `)
}

const readViaCep = async (postalCode: string): Promise<PostalPlace | null> => {
    const response = await fetchJson(`https://viacep.com.br/ws/${postalCode}/json/`, {
        Accept: 'application/json',
        'User-Agent': 'TioDePet/1.0',
    })
    if (response.status === 400) return null
    if (!response.ok) throw unavailable()
    const body = await response.json() as {
        erro?: boolean | string
        logradouro?: string
        bairro?: string
        localidade?: string
        uf?: string
    }
    if (body.erro || !body.localidade || !body.uf) return null
    return {
        logradouro: body.logradouro ?? '',
        bairro: body.bairro ?? '',
        localidade: body.localidade,
        uf: body.uf,
    }
}

const readGeoapify = async (text: string) => {
    const apiKey = process.env.GEOAPIFY_API_KEY?.trim()
    if (!apiKey) throw unavailable()
    const url = new URL('https://api.geoapify.com/v1/geocode/search')
    url.searchParams.set('text', text)
    url.searchParams.set('filter', 'countrycode:br')
    url.searchParams.set('lang', 'pt')
    url.searchParams.set('limit', '1')
    url.searchParams.set('format', 'json')
    url.searchParams.set('apiKey', apiKey)
    const response = await fetchJson(url.toString(), { Accept: 'application/json' })
    if (response.status === 401 || response.status === 403 || response.status === 429) throw unavailable()
    if (!response.ok) throw unavailable()
    const body = await response.json() as {
        results?: { lat?: number, lon?: number, postcode?: string, rank?: { confidence?: number } }[]
    }
    const hit = body.results?.[0]
    if (!hit || !Number.isFinite(hit.lat) || !Number.isFinite(hit.lon)) return null
    if ((hit.rank?.confidence ?? 0) < 0.5) return null
    const latitude = Number(hit.lat)
    const longitude = Number(hit.lon)
    if (!inBrazil(latitude, longitude)) return null
    const postalDigits = String(hit.postcode ?? '').replace(/\D/g, '')
    return {
        latitude,
        longitude,
        postalCode: postalDigits.length === 8 ? postalDigits : '00000000',
    }
}

type AutocompleteHit = {
    lat?: number
    lon?: number
    formatted?: string
    address_line1?: string
    city?: string
    postcode?: string
    name?: string
    result_type?: string
    suburb?: string
    district?: string
    quarter?: string
    neighbourhood?: string
    state?: string
    state_code?: string
    iso3166_2?: string
    distance?: number
}

export type AddressSuggestion = {
    label: string
    address: string
    postal_code: string | null
    latitude: number
    longitude: number
}

const suggestionFrom = (hit: AutocompleteHit): AddressSuggestion | null => {
    if (!Number.isFinite(hit.lat) || !Number.isFinite(hit.lon)) return null
    const latitude = Number(hit.lat)
    const longitude = Number(hit.lon)
    if (!inBrazil(latitude, longitude)) return null
    const street = hit.address_line1?.trim()
    const city = hit.city?.trim()
    const address = [street, city].filter(Boolean).join(', ') || hit.formatted?.trim() || ''
    if (address.length < 3) return null
    const postalDigits = String(hit.postcode ?? '').replace(/\D/g, '')
    return {
        label: hit.formatted?.trim() || address,
        address: address.slice(0, 200),
        postal_code: postalDigits.length === 8 ? postalDigits : null,
        latitude,
        longitude,
    }
}

const readGeocode = async (url: URL, timeoutMs?: number) => {
    const response = await fetchJson(url.toString(), { Accept: 'application/json' }, timeoutMs)
    if (response.status === 401 || response.status === 403 || response.status === 429) throw unavailable()
    if (!response.ok) throw unavailable()
    return await response.json() as { results?: AutocompleteHit[] }
}

export const autocompleteAddress = async (text: string) => {
    const query = text.trim()
    if (query.length < 3) return []
    const apiKey = process.env.GEOAPIFY_API_KEY?.trim()
    if (!apiKey) throw unavailable()
    const url = new URL('https://api.geoapify.com/v1/geocode/autocomplete')
    url.searchParams.set('text', query)
    url.searchParams.set('filter', 'countrycode:br')
    url.searchParams.set('lang', 'pt')
    url.searchParams.set('limit', '5')
    url.searchParams.set('format', 'json')
    url.searchParams.set('apiKey', apiKey)
    const body = await readGeocode(url)
    return (body.results ?? []).flatMap(hit => {
        const suggestion = suggestionFrom(hit)
        return suggestion ? [suggestion] : []
    })
}

export const reverseAddress = async (latitude: number, longitude: number): Promise<AddressSuggestion | null> => {
    if (!inBrazil(latitude, longitude)) return null
    const apiKey = process.env.GEOAPIFY_API_KEY?.trim()
    if (!apiKey) throw unavailable()
    const url = new URL('https://api.geoapify.com/v1/geocode/reverse')
    url.searchParams.set('lat', String(latitude))
    url.searchParams.set('lon', String(longitude))
    url.searchParams.set('lang', 'pt')
    url.searchParams.set('limit', '1')
    url.searchParams.set('format', 'json')
    url.searchParams.set('apiKey', apiKey)
    const body = await readGeocode(url)
    const hit = body.results?.[0]
    return hit ? suggestionFrom(hit) : null
}

/** Nomes de bairro do ponto, do maior para o menor, sem repetir e sem o nome da própria cidade. */
const districtNames = (hit: AutocompleteHit): string[] => {
    const seen = new Set([placeKey(hit.city ?? '')])
    return [hit.suburb, hit.district, hit.quarter, hit.neighbourhood].flatMap(value => {
        const name = value?.trim().slice(0, 100) ?? ''
        const key = placeKey(name)
        if (!key || seen.has(key)) return []
        seen.add(key)
        return [name]
    })
}

const hitState = (hit: AutocompleteHit) => stateCode(hit.state_code, hit.iso3166_2, hit.state)

const PLACE_TIMEOUT_MS = 4000
const DISTRICT_MAX_DISTANCE_M = 1000

/**
 * Plano 038: bairro e cidade de uma coordenada. `type=street` responde pelo OpenStreetMap, a mesma base das
 * sugestões de bairro. Sem ele, a resposta vem de cadastros de imóveis, com outra grafia e outros limites
 * ("Bonfim" por "Bom Fim", "Bela Vista" por "Petrópolis"), e uma exclusão deixaria de valer sem aviso.
 */
export const reversePlace = async (latitude: number, longitude: number): Promise<Place | null> => {
    if (!inBrazil(latitude, longitude)) return null
    const apiKey = process.env.GEOAPIFY_API_KEY?.trim()
    if (!apiKey) throw unavailable()
    const url = new URL('https://api.geoapify.com/v1/geocode/reverse')
    url.searchParams.set('lat', String(latitude))
    url.searchParams.set('lon', String(longitude))
    url.searchParams.set('type', 'street')
    url.searchParams.set('lang', 'pt')
    url.searchParams.set('limit', '1')
    url.searchParams.set('format', 'json')
    url.searchParams.set('apiKey', apiKey)
    const hit = (await readGeocode(url, PLACE_TIMEOUT_MS)).results?.[0]
    const city = hit?.city?.trim().slice(0, 100)
    const state = hit ? hitState(hit) : null
    if (!hit || !city || !state) return null
    // Rua longe do ponto diz a cidade, mas não o bairro.
    const near = (hit.distance ?? 0) <= DISTRICT_MAX_DISTANCE_M
    return { districts: near ? districtNames(hit) : [], city, state }
}

export const placeFromPostalCode = async (postalCode: string): Promise<Place | null> => {
    const place = await readViaCep(postalCode)
    const state = place ? stateCode(place.uf) : null
    if (!place || !state) return null
    const district = place.bairro.trim()
    return { districts: district ? [district] : [], city: place.localidade.trim(), state }
}

export type AreaSuggestion = {
    kind: 'city' | 'district'
    name: string
    city: string
    state: string
    latitude: number
    longitude: number
}

const areaSuggestionFrom = (hit: AutocompleteHit): AreaSuggestion | null => {
    const city = hit.city?.trim().slice(0, 100)
    const state = hitState(hit)
    if (!city || !state || !Number.isFinite(hit.lat) || !Number.isFinite(hit.lon)) return null
    const point = { latitude: Number(hit.lat), longitude: Number(hit.lon) }
    if (hit.result_type === 'city') {
        // Povoado que o mapa chama de cidade: o município é outro, então não vale como cidade inteira.
        if (placeKey(hit.name ?? city) !== placeKey(city)) return null
        return { kind: 'city', name: city, city, state, ...point }
    }
    if (hit.result_type !== 'suburb' && hit.result_type !== 'district') return null
    const names = districtNames(hit)
    // O nome próprio do resultado, quando ele é um dos bairros do ponto; senão, o maior deles.
    const name = names.find(candidate => placeKey(candidate) === placeKey(hit.name ?? '')) ?? names[0]
    return name ? { kind: 'district', name, city, state, ...point } : null
}

export const suggestAreas = async (text: string, near?: { latitude: number, longitude: number }): Promise<AreaSuggestion[]> => {
    const apiKey = process.env.GEOAPIFY_API_KEY?.trim()
    if (!apiKey) throw unavailable()
    const url = new URL('https://api.geoapify.com/v1/geocode/autocomplete')
    url.searchParams.set('text', text)
    url.searchParams.set('type', 'locality')
    url.searchParams.set('filter', 'countrycode:br')
    if (near) url.searchParams.set('bias', `proximity:${near.longitude},${near.latitude}`)
    url.searchParams.set('lang', 'pt')
    url.searchParams.set('limit', '10')
    url.searchParams.set('format', 'json')
    url.searchParams.set('apiKey', apiKey)
    const seen = new Set<string>()
    return ((await readGeocode(url)).results ?? []).flatMap(hit => {
        const item = areaSuggestionFrom(hit)
        if (!item) return []
        const key = [item.kind, placeKey(item.name), placeKey(item.city), item.state].join('|')
        if (seen.has(key)) return []
        seen.add(key)
        return [item]
    })
}

export const lookupPostalAddress = async (postalCode: string) => {
    const digits = postalCode.replace(/\D/g, '')
    if (digits.length !== 8) return null
    const place = await readViaCep(digits)
    if (!place) return null
    const address = postalAddressLine(place)
    if (!address) return null
    return { postal_code: digits, address }
}

export const locateBaseAddress = async (address: string, postalCode: string): Promise<CoveragePoint | null> => {
    const digits = postalCode.replace(/\D/g, '')
    const label = address.trim()
    const key = addressKey(label)
    if (digits.length !== 8 || !key) return null

    const cached = await readCache(digits, key)
    if (cached) return { ...cached, label }

    const place = await readViaCep(digits)
    if (!place || !addressMatchesPostal(label, place)) return null

    const point = await readGeoapify(geocodeQuery(place, label))
    if (!point) return null
    await writeCache(digits, key, point.latitude, point.longitude)
    return { latitude: point.latitude, longitude: point.longitude, label }
}

export const locateSearchAddress = async (address: string): Promise<CoveragePoint | null> => {
    const label = address.trim()
    const key = addressKey(label)
    if (key.length < 3) return null

    const cached = await readCacheByAddress(key)
    if (cached) return { ...cached, label }

    const cep = label.match(/\b(\d{5})-?(\d{3})\b/)
    if (cep) {
        const byPostal = await locateBaseAddress(label, `${cep[1]}${cep[2]}`)
        if (byPostal) return { ...byPostal, label }
    }

    const point = await readGeoapify(label)
    if (!point) return null
    await writeCache(point.postalCode, key, point.latitude, point.longitude)
    return { latitude: point.latitude, longitude: point.longitude, label }
}
