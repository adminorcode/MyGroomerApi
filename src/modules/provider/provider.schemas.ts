import {z} from 'zod'
import { MomoProvider, PayoutMethod, SERVICE_SPECIES } from './provider.types'
import { MAX_AREA_ITEMS, STATE_CODES, placeKey } from './service-area'

export const registerProviderSchema = z.object({
    payout_method: z.enum(Object.values(PayoutMethod) as [string, ...string[]]),
    momo_number: z.string().optional(),
    momo_provider: z.enum(Object.values(MomoProvider) as [string, ...string[]]).optional(),
    bank_account_number: z.string().optional(),
    bank_account_name: z.string().optional(),
    bank_code: z.string().optional(),
    id_document_url: z.string().optional(),
    service_area: z.string().optional()
}).superRefine((data, ctx) => {
    if (data.payout_method === PayoutMethod.MOBILE_MONEY) {
        if (!data.momo_number) {
            ctx.addIssue({
                code: 'custom',
                path: ['momo_number'],
                message: 'O número do dinheiro móvel é obrigatório'
            })
        }
        if (!data.momo_provider) {
            ctx.addIssue({
                code: 'custom',
                path: ['momo_provider'],
                message: 'A operadora é obrigatória'
            })
        }
    }

    if (data.payout_method === PayoutMethod.BANK) {
        if (!data.bank_account_number) {
            ctx.addIssue({
                code: 'custom',
                path: ['bank_account_number'],
                message: 'O número da conta é obrigatório'
            })
        }
        if (!data.bank_account_name) {
            ctx.addIssue({
                code: 'custom',
                path: ['bank_account_name'],
                message: 'O nome da conta é obrigatório'
            })
        }
        if (!data.bank_code) {
            ctx.addIssue({
                code: 'custom',
                path: ['bank_code'],
                message: 'O código do banco é obrigatório'
            })
        }
    }
})


const NEED_SPECIES = 'Escolha ao menos uma espécie atendida.'

const serviceSpeciesSchema = z.array(z.enum(SERVICE_SPECIES, { error: 'Espécie inválida' }), { error: NEED_SPECIES })
    .min(1, NEED_SPECIES)
    .refine(items => new Set(items).size === items.length, 'Não repita a espécie')
    .transform(items => SERVICE_SPECIES.filter(item => items.includes(item)))

export const addProviderServiceSchema = z.object({
    service_id: z.uuid('Serviço inválido'),
    price: z.number().positive('O preço deve ser maior que zero'),
    species: serviceSpeciesSchema,
})

export const updateProviderServiceSchema = z.object({
    price: z.number().positive('O preço deve ser maior que zero')
}).strict()

const blankToUndefined = (value: unknown) => value === '' || value === null || value === undefined ? undefined : value

// Texto só com espaços equivale a ausência de filtro.
const blankTextToUndefined = (value: unknown) => typeof value === 'string' && value.trim() === '' ? undefined : blankToUndefined(value)

export const coverageSearchSchema = z.object({
    address: z.preprocess(
        blankToUndefined,
        z.string({ error: 'Endereço do atendimento obrigatório' }).trim().min(3, 'Endereço do atendimento obrigatório').max(200, 'O endereço deve ter no máximo 200 caracteres'),
    ),
    service_id: z.preprocess(blankToUndefined, z.uuid('Serviço inválido').optional()),
    category_id: z.preprocess(blankToUndefined, z.uuid('Modalidade inválida').optional()),
    species: z.preprocess(blankToUndefined, z.enum(SERVICE_SPECIES, { error: 'Espécie inválida' }).optional()),
    q: z.preprocess(
        blankTextToUndefined,
        z.string().trim().min(1, 'Informe o nome, o tipo ou o serviço').max(100, 'A busca deve ter no máximo 100 caracteres').optional(),
    ),
    latitude: z.preprocess(blankToUndefined, z.coerce.number().min(-90).max(90).optional()),
    longitude: z.preprocess(blankToUndefined, z.coerce.number().min(-180).max(180).optional()),
}).superRefine((data, ctx) => {
    // Endereço sozinho lista quem atende no raio. Modalidade, serviço e texto só estreitam.
    const hasLatitude = data.latitude !== undefined
    const hasLongitude = data.longitude !== undefined
    if (hasLatitude !== hasLongitude) {
        ctx.addIssue({
            code: 'custom',
            path: ['latitude'],
            message: 'Informe latitude e longitude juntas',
        })
    }
})

export type CoverageSearchQuery = z.infer<typeof coverageSearchSchema>

const menuPrice = z.number().positive('O preço deve ser maior que zero').max(100000, 'O preço deve ser de no máximo 100000').nullable().optional()
const menuMinutes = z.number().int('A duração deve ser um número inteiro de minutos').min(1, 'A duração deve ser de pelo menos 1 minuto').max(600, 'A duração deve ser de no máximo 600 minutos').nullable().optional()

export const menuOfferSchema = z.object({
    id: z.uuid('Serviço inválido').optional(),
    service_id: z.uuid('Serviço inválido').nullable().optional(),
    custom_name: z.string().trim().max(80, 'O nome do serviço deve ter no máximo 80 caracteres').nullable().optional(),
    category_id: z.uuid('Categoria inválida').nullable().optional(),
    professional_type_id: z.uuid('Tipo de profissional inválido').nullable().optional(),
    description: z.string().trim().max(500, 'A descrição deve ter no máximo 500 caracteres').nullable().optional(),
    is_active: z.boolean(),
    species: serviceSpeciesSchema,
    prices: z.object({
        small: menuPrice,
        medium: menuPrice,
        large: menuPrice,
        cat: menuPrice,
    }).partial().optional(),
    durations_minutes: z.object({
        small: menuMinutes,
        medium: menuMinutes,
        large: menuMinutes,
        cat: menuMinutes,
    }).partial().optional(),
}).strict()

export const saveMenuSchema = z.object({
    offers: z.array(menuOfferSchema).max(40, 'O cardápio aceita no máximo 40 serviços'),
}).strict()

export type SaveMenuOffer = z.infer<typeof menuOfferSchema>

const emptyToNull = (value: unknown) => {
    if (typeof value !== 'string') return value
    const trimmed = value.trim()
    return trimmed === '' ? null : trimmed
}

const postalCodeSchema = z.string({ error: 'Informe um CEP com 8 dígitos' })
    .trim()
    .transform(value => value.replace(/\D/g, ''))
    .refine(value => /^\d{8}$/.test(value), 'Informe um CEP com 8 dígitos')

const atMostTwoDecimals = (value: number) => Math.abs(value - Number(value.toFixed(2))) < 1e-9

export const servicePostalCodeSchema = z.object({
    postal_code: postalCodeSchema,
}).strict()

export const addressAutocompleteSchema = z.object({
    text: z.string({ error: 'Informe o endereço' }).trim().min(3, 'Informe pelo menos 3 caracteres').max(200, 'O endereço deve ter no máximo 200 caracteres'),
}).strict()

export const reverseGeocodeSchema = z.object({
    latitude: z.coerce.number({ error: 'Informe a latitude' }),
    longitude: z.coerce.number({ error: 'Informe a longitude' }),
}).strict()

export const serviceLocationPreviewSchema = z.object({
    address: z.string({ error: 'Informe o endereço-base' }).trim().min(3, 'Informe o endereço-base').max(200, 'O endereço deve ter no máximo 200 caracteres'),
    postal_code: postalCodeSchema,
}).strict()

const areaName = (missing: string) => z.string({ error: missing }).trim().max(100, 'O nome deve ter no máximo 100 caracteres')
    .refine(value => placeKey(value).length > 0, missing)

const serviceAreaSchema = z.object({
    kind: z.enum(['city', 'district'], { error: 'Escolha um bairro ou uma cidade' }),
    mode: z.enum(['include', 'exclude'], { error: 'Informe se o item entra ou sai da área' }),
    name: areaName('Informe o nome do bairro ou da cidade'),
    city: areaName('Informe a cidade'),
    state: z.enum(STATE_CODES as [string, ...string[]], { error: 'UF inválida' }),
}).strict().superRefine((item, ctx) => {
    if (item.kind !== 'city') return
    if (item.mode === 'exclude') {
        ctx.addIssue({ code: 'custom', path: ['mode'], message: 'Só um bairro pode ser excluído' })
    }
    if (placeKey(item.name) !== placeKey(item.city)) {
        ctx.addIssue({ code: 'custom', path: ['name'], message: 'O nome da cidade não confere' })
    }
})

const optionalCoordinate = (limit: number) => z.preprocess(blankToUndefined, z.coerce.number().min(-limit).max(limit).optional())

export const areaSuggestionsSchema = z.object({
    q: z.string({ error: 'Informe o bairro ou a cidade' }).trim().min(3, 'Informe pelo menos 3 caracteres').max(100, 'A busca deve ter no máximo 100 caracteres'),
    // Ponto da base, para trazer primeiro os lugares próximos.
    latitude: optionalCoordinate(90),
    longitude: optionalCoordinate(180),
}).strict()

export type AreaSuggestionsQuery = z.infer<typeof areaSuggestionsSchema>

export const saveServiceLocationSchema = z.object({
    address: z.string({ error: 'Informe o endereço-base' }).trim().min(3, 'Informe o endereço-base').max(200, 'O endereço deve ter no máximo 200 caracteres'),
    postal_code: postalCodeSchema,
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    complement: z.preprocess(
        emptyToNull,
        z.string().max(120, 'O complemento deve ter no máximo 120 caracteres').nullable().optional(),
    ),
    // Ausente (app anterior ao plano 038) mantém o valor gravado, como a lista.
    radius_enabled: z.boolean({ error: 'Informe se o raio está ligado' }).optional(),
    // Com o raio desligado, ausente ou nulo mantém o último raio gravado.
    radius_km: z.union([z.null(), z.literal(3), z.literal(5), z.literal(8), z.literal(10)], { error: 'Escolha um raio de 3, 5, 8 ou 10 km' }).optional(),
    // Lista completa: substitui a anterior. Ausente mantém a gravada.
    areas: z.array(serviceAreaSchema).max(MAX_AREA_ITEMS, `A lista aceita no máximo ${MAX_AREA_ITEMS} itens`).optional(),
    travel_fee_mode: z.enum(['included', 'fixed', 'per_km'], { error: 'Escolha a taxa de deslocamento' }),
    travel_fee_fixed: z.number().positive('Informe o valor fixo').max(100000, 'O valor fixo deve ser de no máximo 100000').nullable().optional(),
    travel_fee_per_km: z.number().positive('Informe o valor por quilômetro').max(100000, 'O valor por quilômetro deve ser de no máximo 100000').nullable().optional(),
}).strict().superRefine((data, ctx) => {
    const hasLatitude = data.latitude != null
    const hasLongitude = data.longitude != null
    if (hasLatitude !== hasLongitude) {
        ctx.addIssue({ code: 'custom', path: ['latitude'], message: 'Informe latitude e longitude juntas' })
    }
    if (data.radius_enabled === undefined && data.areas) {
        ctx.addIssue({ code: 'custom', path: ['radius_enabled'], message: 'Informe se o raio está ligado' })
    }
    if (data.radius_enabled !== false && data.radius_km == null) {
        ctx.addIssue({ code: 'custom', path: ['radius_km'], message: 'Escolha um raio de 3, 5, 8 ou 10 km' })
    }
    const areas = data.areas ?? []
    if (data.radius_enabled === false && !areas.some(item => item.mode === 'include')) {
        ctx.addIssue({ code: 'custom', path: ['areas'], message: 'Sem o raio, inclua ao menos uma cidade ou um bairro' })
    }
    const districtKey = (item: typeof areas[number]) => [placeKey(item.name), placeKey(item.city), item.state].join('|')
    const included = new Set(areas.filter(item => item.kind === 'district' && item.mode === 'include').map(districtKey))
    if (areas.some(item => item.kind === 'district' && item.mode === 'exclude' && included.has(districtKey(item)))) {
        ctx.addIssue({ code: 'custom', path: ['areas'], message: 'O mesmo bairro não pode ser incluído e excluído' })
    }
    // Plano 059: cada modalidade aceita só o próprio valor.
    const fields = [
        { mode: 'fixed', key: 'travel_fee_fixed', value: data.travel_fee_fixed, label: 'o valor fixo', title: 'O valor fixo', only: 'no valor fixo' },
        { mode: 'per_km', key: 'travel_fee_per_km', value: data.travel_fee_per_km, label: 'o valor por quilômetro', title: 'O valor por quilômetro', only: 'na faixa por km' },
    ] as const
    for (const field of fields) {
        if (data.travel_fee_mode === field.mode) {
            if (field.value == null) {
                ctx.addIssue({ code: 'custom', path: [field.key], message: `Informe ${field.label}` })
            } else if (!atMostTwoDecimals(field.value)) {
                ctx.addIssue({ code: 'custom', path: [field.key], message: `${field.title} deve ter no máximo duas casas decimais` })
            }
        } else if (field.value != null) {
            ctx.addIssue({ code: 'custom', path: [field.key], message: `${field.title} só vale ${field.only}` })
        }
    }
})

export type ServiceLocationPreviewQuery = z.infer<typeof serviceLocationPreviewSchema>
export type SaveServiceLocationInput = z.infer<typeof saveServiceLocationSchema>

const optionalClock = z.string().trim().max(5).nullable().optional()

const weekdaySchema = z.object({
    enabled: z.boolean(),
    start: optionalClock,
    end: optionalClock,
    break_start: optionalClock,
    break_end: optionalClock,
}).strict()

export const saveWeeklyAvailabilitySchema = z.object({
    days: z.object({
        mon: weekdaySchema,
        tue: weekdaySchema,
        wed: weekdaySchema,
        thu: weekdaySchema,
        fri: weekdaySchema,
        sat: weekdaySchema,
        sun: weekdaySchema,
    }).strict(),
    travel_gap_minutes: z.number().int().refine(
        (value) => value >= 15 && value <= 120 && value % 15 === 0,
        { message: 'Escolha de 15 em 15 minutos, até 2 horas' },
    ),
    // Opcional para clientes antigos: ausente mantém o valor salvo; null desliga a estimativa.
    travel_mode: z.enum(['vehicle', 'public_transport'], { error: 'Escolha veículo ou transporte público' }).nullable().optional(),
    manual_fit: z.boolean(),
}).strict()

export const weeklySlotsQuerySchema = z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Informe a data'),
    duration_minutes: z.coerce.number().int().positive('Informe a duração').max(720, 'A duração deve ser de no máximo 720 minutos'),
}).strict()

export const manualAppointmentSchema = z.object({
    starts_at: z.string().min(1, 'Informe o início'),
    ends_at: z.string().min(1, 'Informe o fim'),
}).strict()

export const providerServiceIdSchema = z.object({
    providerServiceId: z.uuid('Serviço do groomer inválido'),
})

export type SaveWeeklyAvailabilityInput = z.infer<typeof saveWeeklyAvailabilitySchema>
export type WeeklySlotsQuery = z.infer<typeof weeklySlotsQuerySchema>
export type ManualAppointmentInput = z.infer<typeof manualAppointmentSchema>

