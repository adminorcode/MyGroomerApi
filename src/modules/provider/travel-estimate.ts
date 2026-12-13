/**
 * Plano 036: tempo de deslocamento estimado sem provedor de rota.
 * Distância em linha reta × fator de desvio ÷ velocidade média do meio, mais um tempo fixo
 * (estacionar, esperar, caminhar). Ida e volta usam o mesmo valor. Números iniciais, hipótese do plano.
 */
export const TRAVEL_MODES = ['vehicle', 'public_transport'] as const
export type TravelMode = (typeof TRAVEL_MODES)[number]

export const isTravelMode = (value: unknown): value is TravelMode =>
    typeof value === 'string' && (TRAVEL_MODES as readonly string[]).includes(value)

/** Desvio da rota sobre a linha reta; o mesmo número serve ao tempo (036) e à taxa por km (059). */
export const ROUTE_DETOUR_FACTOR = 1.4
const TRAVEL_PROFILE: Record<TravelMode, { speedKmh: number, fixedMinutes: number }> = {
    vehicle: { speedKmh: 25, fixedMinutes: 5 },
    public_transport: { speedKmh: 15, fixedMinutes: 10 },
}
export const MIN_TRAVEL_MINUTES = 10
export const MAX_TRAVEL_MINUTES = 240

export type Coordinates = { latitude: number, longitude: number }

export const distanceKm = (from: Coordinates, to: Coordinates): number => {
    const radians = (degrees: number) => degrees * Math.PI / 180
    const dLat = radians(to.latitude - from.latitude)
    const dLon = radians(to.longitude - from.longitude)
    const a = Math.sin(dLat / 2) ** 2
        + Math.cos(radians(from.latitude)) * Math.cos(radians(to.latitude)) * Math.sin(dLon / 2) ** 2
    return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

/** Minutos de um trecho, arredondados para cima em múltiplos de 5, entre 10 e 240. */
export const estimateTravelMinutes = (km: number, mode: TravelMode): number => {
    const profile = TRAVEL_PROFILE[mode]
    const raw = (Math.max(0, km) * ROUTE_DETOUR_FACTOR / profile.speedKmh) * 60 + profile.fixedMinutes
    // Arredonda em centésimos antes do teto para não subir 5 minutos por resíduo de ponto flutuante.
    const minutes = Math.ceil(Math.round(raw * 100) / 100 / 5) * 5
    return Math.min(MAX_TRAVEL_MINUTES, Math.max(MIN_TRAVEL_MINUTES, minutes))
}
