import type { AreaStatus } from '../provider/service-area'

export enum BookingStatus {
    PENDING_PAYMENT = 'pending_payment',
    PENDING_CONFIRMATION = 'pending_confirmation',
    CONFIRMED = 'confirmed',
    EN_ROUTE = 'en_route',
    CANCELLED = 'cancelled',
    IN_PROGRESS = 'in_progress',
    COMPLETED = 'completed'
}

export interface Booking{
    id:string
    customer_id:string
    pet_id?: string | null
    pet_name?: string | null
    pet_species?: string | null
    pet_breed?: string | null
    pet_size?: string | null
    pet_age_years?: number | null
    pet_notes?: string | null
    provider_service_id:string
    scheduled_at:Date
    duration_minutes?: number | null
    service_price?: number | null
    booking_status: BookingStatus
    provider_rejected_at?: Date | null
    tutor_products?: string | null
    travel_minutes?: number | null
    travel_fee_mode?: 'included' | 'fixed' | 'per_km' | null
    travel_fee_amount?: number | null
    travel_fee_per_km?: number | null
    travel_round_trip_km?: number | null
    /** Serviço + deslocamento gravados; null quando o deslocamento por km ficou a combinar. */
    total_price?: number | null
    customer_location:string
    customer_latitude?: number
    customer_longitude?: number
    customer_name?:string
    customer_email?:string
    customer_phone?: string | null
    price?:number
    service_name?:string
    provider_name?:string
    provider_user_id?:string
    created_at:Date
    updated_at:Date
}


export type CreateBookingInput = {
    customer_id:string
    pet_id:string
    provider_service_id:string
    scheduled_at: Date | string
    duration_minutes?: number
    service_price?: number
    customer_location:string
    customer_latitude?: number
    customer_longitude?: number
    tutor_products?: string | null
    travel_minutes?: number | null
    travel_fee_mode?: 'included' | 'fixed' | 'per_km' | null
    travel_fee_amount?: number | null
    travel_fee_per_km?: number | null
    travel_round_trip_km?: number | null
    area_status?: AreaStatus | null
}

export type UpdateBookingStatus = {
    booking_status: BookingStatus
}
