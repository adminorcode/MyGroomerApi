import { execute, sql } from '../../shared/db/drizzle'
import { logger } from '../../config/logger.config'

/**
 * Ticket 068: registro das buscas do tutor (AC-04). Guarda só a área, o filtro de catálogo,
 * o dia (fuso America/Sao_Paulo) e se houve resultado. Nunca o usuário, o endereço digitado,
 * o texto livre nem as coordenadas.
 */

const TIMEZONE = 'America/Sao_Paulo'
const AREA_MAX = 80

const UFS = new Set([
    'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA',
    'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
])

// Trecho que começa como logradouro não é bairro nem cidade: fica fora do registro.
const STREET = /^(rua|r\.|av\.?|avenida|al\.?|alameda|travessa|tv\.?|trav\.?|estrada|estr\.?|rodovia|rod\.?|praça|praca|pç\.?|largo|beco|via|viela|servidão|servidao|passagem|ladeira|vila\s+\d|quadra|qd\.?|conjunto|cj\.?|condomínio|condominio|bloco|apto|apartamento|casa|lote|km)\b/i

export type SearchArea =
    | { area_kind: 'neighborhood', area: string, city: string | null }
    | { area_kind: 'city', area: string, city: string }
    | { area_kind: 'unknown', area: null, city: null }

const clean = (value: string) => value.replace(/\s+/g, ' ').trim().slice(0, AREA_MAX)

const isNoise = (part: string) => {
    if (!part) return true
    if (UFS.has(part.toUpperCase()) && part.length === 2) return true
    if (/^brasil$/i.test(part)) return true
    // Número, CEP, complemento numérico ("123", "01310-100", "apto 12", "s/n").
    if (/\d/.test(part)) return true
    if (/^s\/?n$/i.test(part)) return true
    return false
}

/**
 * Área de uma busca a partir do texto do endereço, sem guardar o texto.
 * Formatos comuns: "Rua X, 123 - Bairro, Cidade - UF, CEP" e "Rua X, 123, Cidade".
 * A cidade é o último trecho útil; o bairro, o trecho anterior a ela quando não parece logradouro.
 */
export const searchArea = (address: string): SearchArea => {
    const parts = address
        .split(/,|\s[-–—]\s/)
        .map(part => clean(part))
        .filter(part => !isNoise(part))
    if (parts.length === 0) return { area_kind: 'unknown', area: null, city: null }

    const city = parts[parts.length - 1]
    if (STREET.test(city)) return { area_kind: 'unknown', area: null, city: null }

    const before = parts.length >= 2 ? parts[parts.length - 2] : null
    if (before && !STREET.test(before)) return { area_kind: 'neighborhood', area: before, city }
    // Um trecho só, sem número e sem cara de logradouro: é a cidade (ou um bairro sem cidade).
    return { area_kind: 'city', area: city, city }
}

export const recordCoverageSearch = async (input: {
    address: string
    serviceId?: string
    categoryId?: string
    hasResult: boolean
}) => {
    const area = searchArea(input.address)
    try {
        await execute(undefined, sql`
            INSERT INTO search_log (searched_on, area_kind, area, city, service_id, category_id, has_result)
            VALUES (
                (now() AT TIME ZONE ${TIMEZONE})::date,
                ${area.area_kind}, ${area.area}, ${area.city},
                (SELECT id FROM services WHERE id = ${input.serviceId ?? null}::uuid),
                (SELECT id FROM categories WHERE id = ${input.categoryId ?? null}::uuid),
                ${input.hasResult}
            )
        `)
    } catch (error) {
        // A busca do tutor nunca quebra por causa do registro (AC-04): loga e segue.
        logger.error('Falha ao registrar a busca para as métricas do beta', { error: error instanceof Error ? error.message : String(error) })
    }
}
