import { z } from 'zod'
import { publicPhotoSchema } from '../provider/public-profile.schemas'
import { PET_CARE_DETAIL_MAX, PET_CARE_KINDS, PET_SIZES, PET_SPECIES, PetCareKind, VACCINATION_STATUSES } from './pet.types'

const isStoredWeightKg = (value: number) => {
    const cents = Math.round(value * 100)
    return cents >= 1 && cents <= 99999 && Math.abs(value * 100 - cents) < 1e-6
}

const emptyText = (value: unknown) => {
    if (typeof value !== 'string') return value
    const trimmed = value.trim()
    return trimmed === '' ? null : trimmed
}

/** Tipos cujo detalhe é obrigatório, com a mensagem mostrada junto do campo. */
export const PET_CARE_DETAIL_REQUIRED: Partial<Record<PetCareKind, string>> = {
    allergy: 'Informe qual alergia',
    medication: 'Informe o remédio',
    other: 'Informe o que o profissional precisa saber',
}

const careItemSchema = z.object({
    kind: z.enum(PET_CARE_KINDS, { error: 'Tipo de cuidado inválido' }),
    detail: z.preprocess(
        emptyText,
        z.string({ error: 'Detalhe inválido' })
            .max(PET_CARE_DETAIL_MAX, `O detalhe deve ter no máximo ${PET_CARE_DETAIL_MAX} caracteres`)
            .nullable()
            .optional(),
    ),
}).transform(item => ({ kind: item.kind, detail: item.detail ?? null }))

export const petCareSchema = z.object({
    nothing_to_report: z.boolean({ error: 'Informe se há algo a relatar' }).optional().default(false),
    items: z.array(careItemSchema, { error: 'Itens de cuidado inválidos' }).optional().default([]),
}, { error: 'Cuidados inválidos' }).superRefine((care, ctx) => {
    const seen = new Set<string>()
    care.items.forEach((item, index) => {
        if (seen.has(item.kind)) {
            ctx.addIssue({ code: 'custom', path: ['items', index, 'kind'], message: 'Cada cuidado pode aparecer só uma vez' })
        }
        seen.add(item.kind)
        const required = PET_CARE_DETAIL_REQUIRED[item.kind]
        if (required && !item.detail) {
            ctx.addIssue({ code: 'custom', path: ['items', index, 'detail'], message: required })
        }
    })
    if (care.nothing_to_report && care.items.length > 0) {
        ctx.addIssue({ code: 'custom', path: ['nothing_to_report'], message: 'Com "Nada a informar", não marque nenhum cuidado' })
    }
})

export const savePetSchema = z.object({
    name: z.string({ error: 'Informe o nome do pet' }).trim().min(1, 'Informe o nome do pet').max(60, 'O nome deve ter no máximo 60 caracteres'),
    species: z.enum(PET_SPECIES, { error: 'Informe a espécie' }),
    breed: z.string({ error: 'Informe a raça' }).trim().min(1, 'Informe a raça').max(80, 'A raça deve ter no máximo 80 caracteres'),
    // Plano 074: gato não tem porte. O app já instalado ainda o envia, e o controller o descarta.
    size: z.enum(PET_SIZES, { error: 'Informe o porte' }).nullable().optional(),
    age_years: z.number({ error: 'Informe a idade em anos' }).int('Informe a idade em anos').min(0, 'A idade não pode ser negativa').max(40, 'Informe uma idade de até 40 anos'),
    weight_kg: z.number({ error: 'Informe o peso em kg' })
        .gt(0, 'O peso precisa ser maior que zero')
        .lte(999.99, 'Informe um peso de até 999,99 kg')
        .refine(isStoredWeightKg, 'Informe o peso com até duas casas decimais'),
    photo: publicPhotoSchema.optional(),
    vaccination_status: z.enum(VACCINATION_STATUSES, { error: 'Informe a vacinação' }),
    care: petCareSchema.optional(),
}).refine(pet => pet.species === 'cat' || pet.size != null, {
    path: ['size'],
    message: 'Informe o porte',
    // Roda mesmo com outros campos inválidos, para a resposta trazer todos os erros juntos.
    when: ({ value }) => typeof value === 'object' && value !== null,
})

export const petIdSchema = z.object({
    petId: z.uuid('Pet inválido'),
})

export type SavePetSchema = z.infer<typeof savePetSchema>
