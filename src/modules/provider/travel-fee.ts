/**
 * Plano 059: taxa de deslocamento cobrada pelo profissional e mostrada ao tutor antes do pedido.
 * Sem taxa, valor fixo ou valor por km. No por km, o tutor paga ida e volta: a distância de ida é a
 * do plano 036 (linha reta × fator de desvio), dobrada e arredondada para 0,1 km antes da conta,
 * para que o número mostrado feche: 10,4 km × R$ 2,00 = R$ 20,80. Dinheiro em centavos inteiros.
 */
import { Coordinates, ROUTE_DETOUR_FACTOR, distanceKm } from './travel-estimate'

export const TRAVEL_FEE_MODES = ['included', 'fixed', 'per_km'] as const
export type TravelFeeMode = (typeof TRAVEL_FEE_MODES)[number]

export const isTravelFeeMode = (value: unknown): value is TravelFeeMode =>
    typeof value === 'string' && (TRAVEL_FEE_MODES as readonly string[]).includes(value)

export type TravelFeeSettings = {
    travel_fee_mode: unknown
    travel_fee_fixed: unknown
    travel_fee_per_km: unknown
    base_latitude: unknown
    base_longitude: unknown
}

export type TravelFeeQuote = {
    mode: TravelFeeMode
    /** Valor do deslocamento; null quando o por km não pôde ser calculado. */
    amount: number | null
    /** Tarifa por km, só no por km. */
    per_km: number | null
    /** Distância de ida e volta em 0,1 km, só no por km calculado. */
    round_trip_km: number | null
}

/** Taxa do perfil público: o valor fixo ou a tarifa por km; 0 sem taxa. */
export type PublicTravelFee = { mode: TravelFeeMode, amount: number }

const toCents = (value: number) => Math.round(value * 100)
const fromCents = (cents: number) => cents / 100

const positiveMoney = (value: unknown): number | null => {
    if (value == null) return null
    const amount = Number(value)
    return Number.isFinite(amount) && amount > 0 ? fromCents(toCents(amount)) : null
}

const coordinate = (value: unknown): number | null => {
    if (value == null || value === '') return null
    const number = Number(value)
    return Number.isFinite(number) ? number : null
}

export const roundTripKm = (base: Coordinates, customer: Coordinates): number => {
    const raw = distanceKm(base, customer) * ROUTE_DETOUR_FACTOR * 2
    // Arredonda em milésimos antes do décimo para não errar por resíduo de ponto flutuante.
    return Math.round(Math.round(raw * 1000) / 100) / 10
}

/** Centavos de km × tarifa, sem acumular float: décimos de km × centavos ÷ 10. */
/** Teto do deslocamento calculado: o mesmo do valor digitado pelo profissional. */
export const MAX_TRAVEL_FEE = 100000
/** Cabe em numeric(6,1) com folga. */
export const MAX_ROUND_TRIP_KM = 9999.9

export const perKmAmount = (km: number, perKm: number): number =>
    fromCents(Math.round(Math.round(km * 10) * toCents(perKm) / 10))

export const publicTravelFee = (settings: Pick<TravelFeeSettings, 'travel_fee_mode' | 'travel_fee_fixed' | 'travel_fee_per_km'>): PublicTravelFee | null => {
    const mode = settings.travel_fee_mode
    if (!isTravelFeeMode(mode)) return null
    if (mode === 'included') return { mode, amount: 0 }
    const amount = positiveMoney(mode === 'fixed' ? settings.travel_fee_fixed : settings.travel_fee_per_km)
    return amount == null ? null : { mode, amount }
}

export const quoteTravelFee = (settings: TravelFeeSettings, customer: Coordinates | null): TravelFeeQuote | null => {
    const fee = publicTravelFee(settings)
    if (!fee) return null
    if (fee.mode === 'included') return { mode: 'included', amount: 0, per_km: null, round_trip_km: null }
    if (fee.mode === 'fixed') return { mode: 'fixed', amount: fee.amount, per_km: null, round_trip_km: null }
    const baseLatitude = coordinate(settings.base_latitude)
    const baseLongitude = coordinate(settings.base_longitude)
    if (!customer || baseLatitude == null || baseLongitude == null) {
        return { mode: 'per_km', amount: null, per_km: fee.amount, round_trip_km: null }
    }
    const km = roundTripKm({ latitude: baseLatitude, longitude: baseLongitude }, customer)
    const amount = perKmAmount(km, fee.amount)
    // Distância absurda (coordenada fora da realidade do atendimento): fica a combinar, sem estourar numeric(10,2).
    if (amount > MAX_TRAVEL_FEE || km > MAX_ROUND_TRIP_KM) return { mode: 'per_km', amount: null, per_km: fee.amount, round_trip_km: null }
    return { mode: 'per_km', amount, per_km: fee.amount, round_trip_km: km }
}

/** Serviço + deslocamento; null quando o deslocamento não foi calculado. Sem taxa gravada, o serviço. */
export const totalPrice = (servicePrice: number, quote: TravelFeeQuote | null): number | null => {
    if (!quote) return servicePrice
    if (quote.amount == null) return null
    return fromCents(toCents(servicePrice) + toCents(quote.amount))
}
