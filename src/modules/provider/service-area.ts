import { foldAddress } from './postal-address'

/** Plano 038: regra única da área de atendimento, usada pela busca do tutor e pela criação do pedido. */
export type AreaKind = 'city' | 'district'
export type AreaMode = 'include' | 'exclude'
export type AreaStatus = 'inside' | 'outside' | 'unknown'

export type AreaRule = {
    kind: AreaKind
    mode: AreaMode
    name_key: string
    city_key: string
    state: string
}

/**
 * Lugar de um endereço. `districts` traz todos os nomes que o mapa dá ao ponto (bairro e subdivisões),
 * do maior para o menor; vazio = bairro não identificado. Cidade e UF nulas = lugar desconhecido.
 */
export type Place = { districts: string[], city: string | null, state: string | null }

export const UNKNOWN_PLACE: Place = { districts: [], city: null, state: null }

/** Teto de segurança do corpo da requisição; não é limite de produto. */
export const MAX_AREA_ITEMS = 200

const STATE_NAMES: Record<string, string> = {
    AC: 'Acre', AL: 'Alagoas', AP: 'Amapá', AM: 'Amazonas', BA: 'Bahia', CE: 'Ceará', DF: 'Distrito Federal',
    ES: 'Espírito Santo', GO: 'Goiás', MA: 'Maranhão', MT: 'Mato Grosso', MS: 'Mato Grosso do Sul',
    MG: 'Minas Gerais', PA: 'Pará', PB: 'Paraíba', PR: 'Paraná', PE: 'Pernambuco', PI: 'Piauí',
    RJ: 'Rio de Janeiro', RN: 'Rio Grande do Norte', RS: 'Rio Grande do Sul', RO: 'Rondônia', RR: 'Roraima',
    SC: 'Santa Catarina', SP: 'São Paulo', SE: 'Sergipe', TO: 'Tocantins',
}

export const STATE_CODES = Object.keys(STATE_NAMES)

const codeByName = new Map(Object.entries(STATE_NAMES).map(([code, name]) => [foldAddress(name), code]))

/** Aceita a sigla ("RS", "BR-RS") ou o nome do estado. */
export const stateCode = (...values: (string | null | undefined)[]): string | null => {
    for (const value of values) {
        if (!value) continue
        const code = value.trim().toUpperCase().replace(/^BR-/, '')
        if (STATE_CODES.includes(code)) return code
        const named = codeByName.get(foldAddress(value))
        if (named) return named
    }
    return null
}

/** Nome comparável: sem acento, sem caixa e sem pontuação. */
export const placeKey = (name: string): string => foldAddress(name).slice(0, 100)

export type AreaSettings = {
    radius_enabled: boolean
    radius_km: number | null
    areas: AreaRule[]
}

export const evaluateArea = (settings: AreaSettings, distanceKm: number | null, place: Place): AreaStatus => {
    const cityKey = place.city && place.state ? placeKey(place.city) : null
    const districtKeys = new Set(place.districts.map(placeKey))
    const inCity = (rule: AreaRule) => rule.city_key === cityKey && rule.state === place.state

    /** `null` = não dá para saber. */
    const matchesDistrict = (mode: AreaMode): boolean | null => {
        const rules = settings.areas.filter(rule => rule.kind === 'district' && rule.mode === mode)
        if (!rules.length) return false
        if (!cityKey) return null
        const local = rules.filter(inCity)
        if (local.some(rule => districtKeys.has(rule.name_key))) return true
        return local.length > 0 && districtKeys.size === 0 ? null : false
    }

    const excluded = matchesDistrict('exclude')
    if (excluded) return 'outside'

    const cities = settings.areas.filter(rule => rule.kind === 'city')
    const inRadius = settings.radius_enabled && settings.radius_km != null
        && distanceKm != null && distanceKm <= settings.radius_km
    const includedDistrict = matchesDistrict('include')
    if (inRadius || includedDistrict || (cityKey != null && cities.some(inCity))) {
        return excluded === null ? 'unknown' : 'inside'
    }
    return includedDistrict === null || (cityKey == null && cities.length > 0) ? 'unknown' : 'outside'
}
