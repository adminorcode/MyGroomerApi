export interface Review {
    id: string
    customer_id: string
    provider_user_id: string
    booking_id: string
    rating: number
    comment?: string
    created_at: Date
    updated_at: Date
    /** 066: situação da moderação (migração 033). Nota e texto nunca mudam. */
    hidden_at?: Date | null
    hidden_reason?: string | null
}

export type CreateReviewInput = {
    customer_id: string
    provider_user_id: string
    booking_id: string
    rating: number
    comment?: string
}
