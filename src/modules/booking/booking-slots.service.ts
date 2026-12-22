import { PoolClient } from 'pg'
import { AppError } from '../../shared/errors'
import { withTransaction } from '../../shared/db/transaction'
import { lockProviderAgenda } from '../provider/agenda.service'
import { readWeeklySlots, resolveTravel } from '../provider/weekly-availability.service'
import { totalPrice } from '../provider/travel-fee'
import { saoPauloParts } from '../provider/weekly-availability.slots'
import { findProviderServiceById, isProviderVerified, PROVIDER_NOT_VERIFIED_MESSAGE } from '../provider/provider.service'
import { isPetPhotoRequired } from '../../config/runtime.config'
import { findPetForOwner, petHasPhoto } from '../pet/pet.service'

export type BookingSlotInput = {
    provider_service_id: string
    pet_id: string
    date: string
    exclude_booking_id?: string
    customer_latitude?: number | string | null
    customer_longitude?: number | string | null
}

export const customerCoordinates = (input: Pick<BookingSlotInput, 'customer_latitude' | 'customer_longitude'>) => {
    if (input.customer_latitude == null || input.customer_longitude == null) return null
    const latitude = Number(input.customer_latitude)
    const longitude = Number(input.customer_longitude)
    return Number.isFinite(latitude) && Number.isFinite(longitude) ? { latitude, longitude } : null
}

/** Acquires the provider lock before reading menu, pet and routine. */
export const prepareBookingSlots = async (ownerId: string, input: BookingSlotInput, client: PoolClient) => {
    const offerRef = await findProviderServiceById(input.provider_service_id, client)
    if (!offerRef) throw new AppError('Serviço do groomer não encontrado', 404)
    await lockProviderAgenda(offerRef.provider_id, client)
    // 076: profissional sem aprovação da equipe não recebe pedidos novos. Reagendar um atendimento
    // já marcado (exclude_booking_id) continua possível.
    if (!input.exclude_booking_id && !await isProviderVerified(offerRef.provider_id, client)) {
        throw new AppError(PROVIDER_NOT_VERIFIED_MESSAGE, 422)
    }
    const pet = await findPetForOwner(input.pet_id, ownerId, client, true)
    if (!pet) throw new AppError('Pet não encontrado', 404)
    // Reagendar um atendimento já marcado não pode exigir que o groomer complete o pet.
    if (!input.exclude_booking_id) {
        if (pet.weight_kg == null || pet.weight_kg <= 0) {
            throw new AppError('Complete o peso do pet antes de usá-lo.', 409)
        }
        if (isPetPhotoRequired() && !petHasPhoto(pet)) {
            throw new AppError('Complete a foto do pet antes de usá-lo.', 409)
        }
    }
    const offer = await findProviderServiceById(input.provider_service_id, client, true)
    if (!offer || offer.provider_id !== offerRef.provider_id || offer.is_active === false) {
        throw new AppError('Serviço do groomer não encontrado', 404)
    }
    const size = pet.size
    const duration = Number(offer[`duration_${size}_minutes` as const])
    const priceValue = offer[`price_${size}` as const]
    const price = Number(priceValue)
    if (!Number.isInteger(duration) || duration <= 0 || duration > 600 || priceValue == null || !Number.isFinite(price) || price < 0) {
        throw new AppError('Este serviço não tem preço e duração disponíveis para o porte do pet.', 409)
    }
    // Plano 036: a estimativa fica gravada no pedido para o aviso de conflito; não filtra horários.
    // Plano 059: a taxa de deslocamento sai da mesma leitura; o app só exibe.
    const travel = await resolveTravel(offer.provider_id, customerCoordinates(input), client)
    const slots = (await readWeeklySlots(offer.provider_id, input.date, duration, client, input.exclude_booking_id))
        .filter(instant => new Date(instant).getTime() > Date.now())
    return {
        slots,
        duration_minutes: duration,
        price,
        travel_minutes: travel.minutes,
        travel_fee: travel.fee,
        total_price: totalPrice(price, travel.fee),
        timezone: 'America/Sao_Paulo' as const,
    }
}

export const listBookingSlots = async (ownerId: string, input: BookingSlotInput) => (
    withTransaction(client => prepareBookingSlots(ownerId, input, client))
)

export const revalidateBookingSlot = async (
    ownerId: string,
    input: Omit<BookingSlotInput, 'date'> & { scheduled_at: string },
    client: PoolClient,
) => {
    const instant = new Date(input.scheduled_at)
    const parts = saoPauloParts(instant)
    if (!parts) throw new AppError('Horário inválido.', 400)
    const prepared = await prepareBookingSlots(ownerId, { ...input, date: parts.date }, client)
    if (!prepared.slots.includes(instant.toISOString())) {
        throw new AppError('Este horário não está mais disponível. Escolha outro horário.', 409)
    }
    return prepared
}
