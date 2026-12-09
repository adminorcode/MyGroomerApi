import { z } from 'zod'

const isMonday = (value: string) => {
    const [year, month, day] = value.split('-').map(Number)
    const date = new Date(Date.UTC(year, month - 1, day))
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day && date.getUTCDay() === 1
}

/** `week`: segunda-feira da semana (AAAA-MM-DD). Sem ele, a semana atual em America/Sao_Paulo. */
export const adminMetricsQuerySchema = z.object({
    week: z.string()
        .trim()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'Informe a semana no formato AAAA-MM-DD.')
        .refine(isMonday, 'A semana começa numa segunda-feira válida.')
        .optional(),
}).strict()

export type AdminMetricsQuery = z.infer<typeof adminMetricsQuerySchema>
