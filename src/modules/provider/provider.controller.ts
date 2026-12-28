import { Request, Response } from "express"
import { AppError } from "../../shared/errors"
import {
    deleteProviderService,
    insertProvider,
    insertProviderService,
    fetchProviderServices,
    fetchServiceProviders,
    modifyProviderService,
    findProviderByUserId,
    findProviderServiceById,
    findProviderServiceByIdWithProviderDetails,
    findPublicProfileByOfferId,
    fetchProvidersByCoverage,
} from "./provider.service"
import { readProviderMenu, saveProviderMenu as writeProviderMenu } from "./provider-menu.service"
import { SaveMenuOffer } from "./provider.schemas"
import { listProviderPayouts } from '../payout/payout.service'
import { hasBookingsForProviderService } from '../booking/booking.service'
import { withTransaction } from '../../shared/db/transaction'
import { autocompleteAddress, inBrazil, locateBaseAddress, locateSearchAddress, lookupPostalAddress, reverseAddress, suggestAreas } from "./base-geocoder"
import { locatePlace, locateTypedPlace } from "./place.service"
import { listProvidersServing } from "./service-area.service"
import { AreaSuggestionsQuery, CoverageSearchQuery, ManualAppointmentInput, SaveServiceLocationInput, SaveWeeklyAvailabilityInput, ServiceLocationPreviewQuery, WeeklySlotsQuery } from "./provider.schemas"
import { readServiceLocation, writeServiceLocation } from "./service-location.service"
import { createManualAppointment, readOpenDates, readWeeklyAvailability, readWeeklySlots, writeWeeklyAvailability } from "./weekly-availability.service"
import { QueryType } from "../../types/pagination.types"
import { CreateProvider, CreateProviderService, PayoutMethod } from "./provider.types"
import { assignProviderRole } from '../auth/auth.service'
import { Role } from '../auth/user.types'
import { generateJwtToken } from '../../shared/auth/jwt'
import { recordCoverageSearch } from '../admin-metrics/search-log'


// Create a Provider Service
export const createProviderService = async (req: Request, res: Response) => {
    const providerServiceData = req.body as Parameters<typeof insertProviderService>[1]

    if(!req.user){
        throw new AppError('Não autorizado', 401)
    }

    if (!providerServiceData.service_id || providerServiceData.price === undefined) {
        throw new AppError('Campos obrigatórios ausentes', 400)
    }

    const provider = await findProviderByUserId(req.user.id)

    if(!provider){
        throw new AppError('Perfil do groomer não encontrado', 404)
    }

    const createdProviderService = await insertProviderService(provider.id, providerServiceData)

    res.status(201).json({
        success: true,
        data: createdProviderService
    })
}

// Get a Provider Service by ID
export const getProviderServiceById = async (req: Request, res: Response) => {
    const { providerServiceId } = req.params
    const providerService = await findProviderServiceByIdWithProviderDetails(providerServiceId as string)

    if (!providerService) {
        throw new AppError('Serviço do groomer não encontrado', 404)
    }

    // 076: oferta inativa ou de profissional sem aprovação da equipe só aparece para o dono.
    if (providerService.is_active === false || providerService.is_verified !== true) {
        const owner = req.user ? await findProviderByUserId(req.user.id) : null
        if (!owner || owner.id !== providerService.provider_id) {
            throw new AppError('Serviço do groomer não encontrado', 404)
        }
    }

    res.status(200).json({
        success: true,
        data: providerService
    })
}

export const getPublicProfile = async (req: Request, res: Response) => {
    const { providerServiceId } = req.params
    const profile = await findPublicProfileByOfferId(providerServiceId as string, req.user?.id)

    if (!profile) {
        throw new AppError('Perfil do profissional não encontrado', 404)
    }

    res.status(200).json({
        success: true,
        data: profile,
    })
}

// Get Provider Services (with pagination/search)
export const getProviderServices = async (req: Request, res: Response) => {
    if (!req.user) {
        throw new AppError('Não autorizado', 401)
    }

    const { providerId } = req.query
    const query: QueryType = {
        page: parseInt(req.query.page as string) || 1,
        limit: parseInt(req.query.limit as string) || 10
    }

    const owner = await findProviderByUserId(req.user.id)
    let providerIdToUse = providerId as string | undefined

    if (!providerIdToUse) {
        if (!owner) {
            throw new AppError('Perfil do groomer não encontrado', 404)
        }
        providerIdToUse = owner.id
    }

    const providerServices = await fetchProviderServices(
        providerIdToUse,
        query,
        owner?.id === providerIdToUse,
    )

    res.status(200).json({
        success: true,
        data: providerServices
    })
}

export const getProviderMenu = async (req: Request, res: Response) => {
    if (!req.user) throw new AppError('Não autorizado', 401)
    const provider = await findProviderByUserId(req.user.id)
    if (!provider) throw new AppError('Perfil do groomer não encontrado', 404)
    const menu = await readProviderMenu(provider.id)
    res.status(200).json({ success: true, data: menu })
}

export const saveProviderMenu = async (req: Request, res: Response) => {
    if (!req.user) throw new AppError('Não autorizado', 401)
    const provider = await findProviderByUserId(req.user.id)
    if (!provider) throw new AppError('Perfil do groomer não encontrado', 404)
    const offers = (req.body as { offers: SaveMenuOffer[] }).offers
    const menu = await writeProviderMenu(provider.id, offers)
    res.status(200).json({ success: true, data: menu })
}

export const searchCoverage = async (req: Request, res: Response) => {
    const query = req.query as unknown as CoverageSearchQuery
    const latitude = query.latitude
    const longitude = query.longitude
    const typed = latitude === undefined || longitude === undefined
    const resolved = typed
        ? await locateSearchAddress(query.address)
        : { latitude, longitude, label: query.address }

    if (!resolved) {
        throw new AppError('Não foi possível localizar este endereço.', 400)
    }

    if (!req.user) throw new AppError('Não autorizado', 401)
    const providerIds = await listProvidersServing(resolved, () => typed
        ? locateTypedPlace(query.address, resolved.latitude, resolved.longitude)
        : locatePlace(resolved.latitude, resolved.longitude))
    const rows = await fetchProvidersByCoverage({
        providerIds,
        latitude: resolved.latitude,
        longitude: resolved.longitude,
        customerId: req.user.id,
        serviceId: query.service_id,
        categoryId: query.category_id,
        species: query.species,
        text: query.q,
    })
    // 068: registro da busca do tutor para as métricas do beta. Sem usuário, endereço nem coordenadas;
    // uma falha na gravação é logada e a busca segue.
    if (req.user.role === Role.CUSTOMER) {
        await recordCoverageSearch({
            address: query.address,
            serviceId: query.service_id,
            categoryId: query.category_id,
            hasResult: rows.length > 0,
        })
    }
    const openDates = await readOpenDates(rows.map(row => row.provider_id))
    const providers = rows.map(row => {
        const open = openDates.get(row.provider_id)
        return {
            ...row,
            is_verified: row.is_verified === true,
            is_favorite: row.is_favorite === true,
            attends_at_home: true,
            available_today: open?.available_today === true,
            next_available_on: open?.next_available_on ?? null,
        }
    })

    res.status(200).json({
        success: true,
        data: {
            address: query.address,
            latitude: resolved.latitude,
            longitude: resolved.longitude,
            providers,
        },
    })
}

// Get All Providers for a specific Service
export const getServiceProviders = async (req: Request, res: Response) => {
    const { serviceId } = req.params

    if (!serviceId || typeof serviceId !== 'string') {
        throw new AppError('Serviço inválido', 400)
    }

    const providers = await fetchServiceProviders(serviceId)

    res.status(200).json({
        success: true,
        data: providers
    })
}

// Update a Provider Service
export const updateProviderService = async (req: Request, res: Response) => {
    if(!req.user){
        throw new AppError('Não autorizado', 401)
    }

    const provider = await findProviderByUserId(req.user.id)

    if(!provider){
        throw new AppError('Groomer não encontrado', 404)
    }

    const { providerServiceId } = req.params
    const updateData: CreateProviderService = req.body
    const existing = await findProviderServiceById(providerServiceId as string)
    if (!existing) throw new AppError('Serviço do groomer não encontrado', 404)

    // check if the provider is the owner of the service
    if(existing.provider_id !== provider.id){
        throw new AppError('Não autorizado', 401)
    }

    const updated = await modifyProviderService(
        providerServiceId as string,
        existing.service_id,
        updateData
    )

    res.status(200).json({
        success: true,
        data: updated
    })
}

export const removeProviderService = async(req:Request, res:Response) => {
    const { providerServiceId } = req.params

    if (!req.user) throw new AppError('Não autorizado', 401)
    const provider = await findProviderByUserId(req.user.id)
    const existing = await findProviderServiceById(providerServiceId as string)
    if (!existing) throw new AppError('Serviço do groomer não encontrado', 404)
    if (!provider || provider.id !== existing.provider_id) throw new AppError('Este serviço não é seu', 403)
    if (await hasBookingsForProviderService(providerServiceId as string)) {
        throw new AppError('Este serviço tem agendamentos e não pode ser excluído', 409)
    }
    const result = await deleteProviderService(providerServiceId as string)

    if(!result){
        throw new AppError('Serviço do groomer não encontrado', 404)
    }

    res.status(200).json({
        success:true,
        message:'Serviço removido'
    })
}

export const registerAsProvider = async (req: Request, res: Response) => {
    const user = req.user
    const providerData: Omit<CreateProvider, 'user_id'> = req.body

    if (!user) {
        throw new AppError('Não autorizado', 401)
    }
    
    const existingProvider = await findProviderByUserId(user.id)
    if (existingProvider) {
        throw new AppError('Você já está cadastrado como groomer', 409)
    }

    if (!providerData.payout_method) {
        throw new AppError('Campos obrigatórios ausentes', 400)
    }

    if (providerData.payout_method === PayoutMethod.MOBILE_MONEY) {
        if (!providerData.momo_number || !providerData.momo_provider) {
            throw new AppError('Informe o número e a operadora do dinheiro móvel', 400)
        }
    } else if (providerData.payout_method === PayoutMethod.BANK) {
        if (!providerData.bank_account_name || !providerData.bank_account_number) {
            throw new AppError('Informe o nome e o número da conta bancária', 400)
        }
    }
    
    const createdProvider = await withTransaction(async (client) => {
        const created = await insertProvider({
            user_id: user.id,
            ...providerData,
        }, client)
        if (!created) throw new AppError('Não foi possível concluir o cadastro de groomer', 500)
        const update = await assignProviderRole(user.id, client)
        if (!update) throw new AppError('Não foi possível atualizar o perfil', 500)
        return created
    })

    // update jwt token provided for authenticated user
    const payload = {
        id: user.id,
        name: user.name,
        email: user.email,
        role: Role.PROVIDER
    }
    const token = generateJwtToken(payload)

    res.status(201).json({
        success: true,
        data: createdProvider,
        token
    })
}

const requireUser = (req: Request) => {
    if (!req.user) throw new AppError('Não autorizado', 401)
}

const requireProvider = async (req: Request) => {
    requireUser(req)
    const provider = await findProviderByUserId(req.user!.id)
    if (!provider) throw new AppError('Perfil do groomer não encontrado', 404)
    return provider
}

export const getServiceLocation = async (req: Request, res: Response) => {
    const provider = await requireProvider(req)
    const location = await readServiceLocation(provider.id)
    res.status(200).json({ success: true, data: location })
}

export const mapTiles = async (req: Request, res: Response) => {
    requireUser(req)
    const apiKey = process.env.GEOAPIFY_API_KEY?.trim()
    if (!apiKey) throw new AppError('Geocodificação indisponível.', 503)
    res.status(200).json({
        success: true,
        data: {
            url: `https://maps.geoapify.com/v1/tile/klokantech-basic/{z}/{x}/{y}.png?apiKey=${apiKey}`,
        },
    })
}

export const autocompleteServiceLocation = async (req: Request, res: Response) => {
    requireUser(req)
    const text = (req.query as { text?: string }).text ?? ''
    const suggestions = await autocompleteAddress(text)
    res.status(200).json({ success: true, data: suggestions })
}

export const suggestServiceAreas = async (req: Request, res: Response) => {
    await requireProvider(req)
    const { q, latitude, longitude } = req.query as unknown as AreaSuggestionsQuery
    const near = latitude != null && longitude != null ? { latitude, longitude } : undefined
    res.status(200).json({ success: true, data: await suggestAreas(q, near) })
}

export const reverseServiceLocation = async (req: Request, res: Response) => {
    requireUser(req)
    const query = req.query as unknown as { latitude: number, longitude: number }
    if (!inBrazil(query.latitude, query.longitude)) {
        throw new AppError('O endereço precisa estar no Brasil.', 400)
    }
    const suggestion = await reverseAddress(query.latitude, query.longitude)
    if (!suggestion) throw new AppError('Não foi possível localizar este ponto.', 400)
    res.status(200).json({ success: true, data: suggestion })
}

export const lookupServicePostalCode = async (req: Request, res: Response) => {
    await requireProvider(req)
    const postalCode = (req.query as { postal_code?: string }).postal_code ?? ''
    const found = await lookupPostalAddress(postalCode)
    if (!found) throw new AppError('Não foi possível localizar este CEP.', 400)
    res.status(200).json({ success: true, data: found })
}

export const previewServiceLocation = async (req: Request, res: Response) => {
    await requireProvider(req)
    const query = req.query as unknown as ServiceLocationPreviewQuery
    const point = await locateBaseAddress(query.address, query.postal_code)
    if (!point) throw new AppError('Não foi possível localizar este endereço.', 400)
    res.status(200).json({ success: true, data: point })
}

export const saveServiceLocation = async (req: Request, res: Response) => {
    const provider = await requireProvider(req)
    const location = await writeServiceLocation(provider.id, req.body as SaveServiceLocationInput)
    res.status(200).json({ success: true, data: location })
}

export const getWeeklyAvailability = async (req: Request, res: Response) => {
    const provider = await requireProvider(req)
    const routine = await readWeeklyAvailability(provider.id)
    res.status(200).json({ success: true, data: routine })
}

export const saveWeeklyAvailability = async (req: Request, res: Response) => {
    const provider = await requireProvider(req)
    const routine = await writeWeeklyAvailability(provider.id, req.body as SaveWeeklyAvailabilityInput)
    res.status(200).json({ success: true, data: routine })
}

export const listWeeklySlots = async (req: Request, res: Response) => {
    const provider = await requireProvider(req)
    const query = req.query as unknown as WeeklySlotsQuery
    const slots = await readWeeklySlots(provider.id, query.date, query.duration_minutes)
    res.status(200).json({ success: true, data: { slots } })
}

export const addManualAppointment = async (req: Request, res: Response) => {
    const provider = await requireProvider(req)
    const appointment = await createManualAppointment(provider.id, req.body as ManualAppointmentInput)
    res.status(201).json({ success: true, data: appointment })
}

export const getProviderEarnings = async (req:Request, res:Response) => {
    if (!req.user) throw new AppError('Não autorizado', 401)

    const transactions = await listProviderPayouts(req.user.id)
    
    const totalEarned = transactions
        .filter(t => t.transaction_status === 'completed')
        .reduce((sum, t) => sum + Number(t.amount), 0)
    
    const pending = transactions
        .filter(t => t.transaction_status === 'pending')
        .reduce((sum, t) => sum + Number(t.amount), 0)
    
    res.status(200).json({
        success: true,
        data: { totalEarned, pending, transactions }
    })
}
