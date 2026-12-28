export type { RegistrationDetails } from './registration.schemas'

export enum PayoutMethod {
    MOBILE_MONEY = 'mobile_money',
    BANK = 'bank'
}

export enum MomoProvider {
    MTN = 'mtn',
    TELECEL = 'telecel',
    AIRTEL_TIGO = 'airtel_tigo'
}

export interface Provider {
    id: string
    user_id: string
    is_verified?: boolean | null
    payout_method: PayoutMethod
    momo_number?: string
    momo_provider?: MomoProvider
    bank_account_number?: string
    bank_account_name?: string
    bank_code?: string
    total_jobs_completed?: number
    id_document_url?: string
    service_area?: string
}

export type CreateProvider = {
    user_id: string
    payout_method?: PayoutMethod
    momo_number?: string
    momo_provider?: MomoProvider
    bank_account_number?: string
    bank_account_name?: string
    bank_code?: string
    id_document_url?: string
    service_area?: string
}

/** Plano 074: espécies que um serviço pode atender. */
export const SERVICE_SPECIES = ['dog', 'cat'] as const
export type ServiceSpecies = typeof SERVICE_SPECIES[number]

export interface ProviderService {
    id: string
    provider_id: string
    service_id: string
    price: number
    is_active?: boolean
    professional_type_id?: string | null
    price_small?: number | null
    price_medium?: number | null
    price_large?: number | null
    duration_small_minutes?: number | null
    duration_medium_minutes?: number | null
    duration_large_minutes?: number | null
    species: ServiceSpecies[]
    price_cat?: number | null
    duration_cat_minutes?: number | null
    created_at?: string
    updated_at?: string
}

export type CreateProviderService = {
    provider_id: string
    service_id: string
    price?: number
    species?: ServiceSpecies[]
}

// Oferta do groomer que passou pelos filtros da busca de cobertura.
export type CoverageService = {
    id: string
    service_id: string | null
    service_name: string
    price: number
    species: ServiceSpecies[]
}

// Um item por groomer. id/service_id/service_name/price referem-se ao serviço de menor preço.
export type CoverageSearchRow = {
    id: string
    provider_id: string
    service_id: string | null
    service_name: string
    name: string
    profile_picture?: string | null
    price: number
    average_rating: number
    review_count: number
    /** Nulo com o raio desligado. */
    radius_km: number | null
    distance_km: number
    professional_types: string[]
    services: CoverageService[]
    is_verified: boolean
    is_favorite: boolean
}

export type CoverageProvider = CoverageSearchRow & {
    attends_at_home: boolean
    available_today: boolean
    next_available_on: string | null
}

import type { PublicTravelFee } from './travel-fee'

export type PublicProfileService = {
    id: string
    name: string
    /** Menor preço entre as espécies atendidas. */
    price: number
    species: ServiceSpecies[]
    /** Menor preço de cada espécie; nulo na espécie não atendida. */
    price_from: Record<ServiceSpecies, number | null>
}

export type PublicProfileArea = {
    /** Nulo com o raio desligado. */
    radius_km: 3 | 5 | 8 | 10 | null
    /** Lugar da base, nunca o endereço. Nulos até o profissional salvar o local de novo. */
    district: string | null
    city: string | null
    state: string | null
    /** Só inclusões: os bairros excluídos são privados. */
    included: { kind: 'city' | 'district', name: string, city: string, state: string }[]
}

export type PublicProfileDay = {
    weekday: number
    start: string
    end: string
}

export type PublicProfile = {
    provider_id: string
    user_id: string
    name: string
    photo_url: string | null
    photo_id: string | null
    is_verified: boolean
    average_rating: number
    review_count: number
    attendance_rules: string | null
    area: PublicProfileArea | null
    /** Plano 059: modalidade e valor (fixo ou tarifa por km; 0 sem taxa). Null sem modalidade gravada. */
    travel_fee: PublicTravelFee | null
    schedule: PublicProfileDay[]
    gallery: { id: string }[]
    services: PublicProfileService[]
}
