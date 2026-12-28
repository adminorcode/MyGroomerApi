export const PET_SPECIES = ['dog', 'cat', 'other'] as const
export const PET_SIZES = ['small', 'medium', 'large'] as const
export const VACCINATION_STATUSES = ['up_to_date', 'not_up_to_date', 'unknown'] as const
/** Ordem da tabela de tipos do plano 054; as leituras devolvem os itens nesta ordem. */
export const PET_CARE_KINDS = ['allergy', 'dryer_stress', 'stranger_agitation', 'medication', 'senior_special_care', 'other'] as const
export const PET_CARE_DETAIL_MAX = 500

export type PetSpecies = typeof PET_SPECIES[number]
export type PetSize = typeof PET_SIZES[number]
export type VaccinationStatus = typeof VACCINATION_STATUSES[number]
export type PetCareKind = typeof PET_CARE_KINDS[number]

export type PetCareItem = {
    kind: PetCareKind
    detail: string | null
}

export type PetCare = {
    nothing_to_report: boolean
    items: PetCareItem[]
}

export type Pet = {
    id: string
    owner_id: string
    name: string
    species: PetSpecies
    breed: string
    /** Nulo para gato, que tem porte único (plano 074). */
    size: PetSize | null
    age_years: number
    photo_url: string | null
    photo_id: string | null
    has_photo: boolean
    weight_kg: number | null
    vaccination_status: VaccinationStatus | null
    care: PetCare
    created_at: Date
    updated_at: Date
}

export type SavePetInput = {
    name: string
    species: PetSpecies
    breed: string
    size: PetSize | null
    age_years: number
    weight_kg: number
    photo: { mime_type: 'image/jpeg' | 'image/png', bytes: Buffer } | null
    vaccination_status: VaccinationStatus
    /** Substitui os cuidados no POST e no PATCH. `care` ausente no corpo chega aqui vazio (README do 054, AC-03). */
    care: PetCare
}
