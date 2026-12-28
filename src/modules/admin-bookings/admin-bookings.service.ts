import { execute, sql } from '../../shared/db/drizzle'
import { AppError } from '../../shared/errors'
import { ADMIN_AUDIT_ACTIONS, ADMIN_AUDIT_TARGETS } from '../admin-audit/admin-audit.actions'
import { AGENDA_TIMEZONE } from '../provider/agenda.window'
import { BookingStatus } from '../booking/booking.types'
import { AdminBookingListQuery } from './admin-bookings.schemas'

/**
 * Consulta de atendimentos pela equipe (épico 060, ticket 064). Só leitura (D10): este módulo
 * não grava nada e não chama a lógica de status de `booking.service.ts`.
 */

const serviceName = sql.raw(`COALESCE(NULLIF(btrim(ps.custom_name), ''), s.name)`)

const bookingJoins = sql.raw(`
    FROM bookings b
    LEFT JOIN users cu ON cu.id = b.customer_id
    LEFT JOIN provider_services ps ON ps.id = b.provider_service_id
    LEFT JOIN services s ON s.id = ps.service_id
    LEFT JOIN providers pr ON pr.id = ps.provider_id
    LEFT JOIN users pu ON pu.id = pr.user_id
    LEFT JOIN pets pt ON pt.id = b.pet_id
`)

const toIso = (value: Date | string | null | undefined) => value == null ? null : new Date(value).toISOString()
const toNumber = (value: unknown) => value == null ? null : Number(value)

/** `%` e `_` digitados na busca são texto, não curinga do ILIKE. */
const likePattern = (term: string) => `%${term.replace(/[\\%_]/g, match => `\\${match}`)}%`

export type AdminBookingListItem = {
    id: string
    scheduled_at: string | null
    created_at: string | null
    booking_status: BookingStatus
    customer_id: string | null
    customer_name: string | null
    provider_user_id: string | null
    provider_name: string | null
    service_name: string | null
    pet_name: string | null
    price: number | null
}

export type AdminBookingPage = {
    items: AdminBookingListItem[]
    page: number
    page_size: number
    total: number
}

type ListRow = Omit<AdminBookingListItem, 'scheduled_at' | 'created_at' | 'price'> & {
    scheduled_at: Date | string | null
    created_at: Date | string | null
    price: string | number | null
}

/**
 * AC-01/AC-02: todos os profissionais, do atendimento mais recente para o mais antigo (data do
 * atendimento; empate pela criação do pedido). O período compara a data do atendimento no horário
 * de Brasília, com os dois dias inclusive.
 */
export const listAdminBookings = async (query: AdminBookingListQuery): Promise<AdminBookingPage> => {
    const { page, page_size: pageSize } = query
    const pattern = query.q ? likePattern(query.q) : null
    const filter = sql`
        WHERE (${query.status ?? null}::text IS NULL OR b.booking_status::text = ${query.status ?? null})
          AND (${query.from ?? null}::date IS NULL
               OR b.scheduled_at >= (${query.from ?? null}::date)::timestamp AT TIME ZONE ${AGENDA_TIMEZONE})
          AND (${query.to ?? null}::date IS NULL
               OR b.scheduled_at < ((${query.to ?? null}::date + 1)::timestamp AT TIME ZONE ${AGENDA_TIMEZONE}))
          AND (${pattern}::text IS NULL OR cu.name ILIKE ${pattern} OR pu.name ILIKE ${pattern})
    `
    const total = await execute<{ total: number }>(undefined, sql`SELECT count(*)::int AS total ${bookingJoins} ${filter}`)
    const rows = await execute<ListRow>(undefined, sql`
        SELECT b.id, b.scheduled_at, b.created_at, b.booking_status,
            cu.id AS customer_id, cu.name AS customer_name,
            pu.id AS provider_user_id, pu.name AS provider_name,
            ${serviceName} AS service_name, pt.name AS pet_name,
            COALESCE(b.service_price, ps.price) AS price
        ${bookingJoins}
        ${filter}
        ORDER BY b.scheduled_at DESC NULLS LAST, b.created_at DESC NULLS LAST, b.id DESC
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
    `)
    return {
        items: rows.rows.map(row => ({
            ...row,
            scheduled_at: toIso(row.scheduled_at),
            created_at: toIso(row.created_at),
            price: toNumber(row.price),
        })),
        page,
        page_size: pageSize,
        total: total.rows[0]?.total ?? 0,
    }
}

export type AdminBookingHistoryEvent = {
    /** `created` · `provider_rejected` · `payment` · `admin_status_change` · `completed` · `last_update` */
    kind: string
    at: string
    /** Status que o evento deixou, quando ele é conhecido. */
    status: BookingStatus | null
    from_status: BookingStatus | null
    actor_name: string | null
    detail: string | null
}

export type AdminBookingDetail = AdminBookingListItem & {
    updated_at: string | null
    completed_at: string | null
    provider_rejected_at: string | null
    duration_minutes: number | null
    travel_minutes: number | null
    customer_location: string | null
    tutor_products: string | null
    customer_email: string | null
    customer_phone: string | null
    provider_email: string | null
    provider_phone: string | null
    pet: {
        id: string
        name: string
        species: string
        breed: string
        /** Vazio para gato: o app já instalado quebra com nulo. */
        size: string
        age_years: number | null
        weight_kg: number | null
    } | null
    payments: { id: string; amount: number | null; status: string | null; payment_date: string | null; created_at: string | null }[]
    review: { id: string; rating: number; comment: string | null; created_at: string | null } | null
    history: AdminBookingHistoryEvent[]
}

type DetailRow = ListRow & {
    updated_at: Date | string | null
    completed_at: Date | string | null
    provider_rejected_at: Date | string | null
    duration_minutes: number | null
    travel_minutes: number | null
    customer_location: string | null
    tutor_products: string | null
    customer_email: string | null
    customer_phone: string | null
    provider_email: string | null
    provider_phone: string | null
    pet_id: string | null
    pet_species: string | null
    pet_breed: string | null
    pet_size: string | null
    pet_age_years: number | null
    pet_weight_kg: string | number | null
}

const trimmedOrNull = (value: string | null) => value?.trim() ? value.trim() : null

/**
 * AC-03: pet, endereço do atendimento, valores, histórico de status e avaliação. Não há tabela
 * de histórico de status: a linha do tempo junta os instantes que o banco guarda (criação,
 * recusa do profissional, pagamentos, conclusão), as trocas feitas pelo admin no rastro (069)
 * e a última atualização com o status atual.
 */
export const getAdminBookingDetail = async (bookingId: string): Promise<AdminBookingDetail> => {
    const result = await execute<DetailRow>(undefined, sql`
        SELECT b.id, b.scheduled_at, b.created_at, b.updated_at, b.completed_at, b.provider_rejected_at,
            b.booking_status, b.duration_minutes, b.travel_minutes, b.customer_location, b.tutor_products,
            cu.id AS customer_id, cu.name AS customer_name, cu.email AS customer_email, cu.phone_number AS customer_phone,
            pu.id AS provider_user_id, pu.name AS provider_name, pu.email AS provider_email, pu.phone_number AS provider_phone,
            ${serviceName} AS service_name, COALESCE(b.service_price, ps.price) AS price,
            pt.id AS pet_id, pt.name AS pet_name, pt.species::text AS pet_species, pt.breed AS pet_breed,
            pt.size::text AS pet_size, pt.age_years AS pet_age_years, pt.weight_kg AS pet_weight_kg
        ${bookingJoins}
        WHERE b.id = ${bookingId}
    `)
    const row = result.rows[0]
    if (!row) throw new AppError('Atendimento não encontrado.', 404)

    const payments = (await execute<{ id: string; amount: string | null; payment_status: string | null; payment_date: Date | string | null; created_at: Date | string | null }>(undefined, sql`
        SELECT id, amount, payment_status::text AS payment_status, payment_date, created_at
        FROM payments WHERE booking_id = ${bookingId}
        ORDER BY created_at ASC, id ASC
    `)).rows.map(payment => ({
        id: payment.id,
        amount: toNumber(payment.amount),
        status: payment.payment_status,
        payment_date: toIso(payment.payment_date),
        created_at: toIso(payment.created_at),
    }))

    const reviewRow = (await execute<{ id: string; rating: number; comment: string | null; created_at: Date | string | null }>(undefined, sql`
        SELECT id, rating, comment, created_at FROM reviews WHERE booking_id = ${bookingId} LIMIT 1
    `)).rows[0]

    const adminChanges = (await execute<{ created_at: Date | string; actor_name: string; changes: Record<string, unknown> | null; reason: string | null }>(undefined, sql`
        SELECT l.created_at, COALESCE(u.name, l.actor_name) AS actor_name, l.changes, l.reason
        FROM admin_audit_log l
        LEFT JOIN users u ON u.id = l.actor_id
        WHERE l.target_type = ${ADMIN_AUDIT_TARGETS.BOOKING}
          AND l.target_id = ${bookingId}
          AND l.action = ${ADMIN_AUDIT_ACTIONS.BOOKING_STATUS_CHANGE}
        ORDER BY l.created_at ASC, l.id ASC
    `)).rows

    const history: AdminBookingHistoryEvent[] = []
    const push = (event: Omit<AdminBookingHistoryEvent, 'at'> & { at: Date | string | null }) => {
        const at = toIso(event.at)
        if (at) history.push({ ...event, at })
    }
    push({ kind: 'created', at: row.created_at, status: null, from_status: null, actor_name: row.customer_name, detail: null })
    push({ kind: 'provider_rejected', at: row.provider_rejected_at, status: BookingStatus.CANCELLED, from_status: null, actor_name: row.provider_name, detail: null })
    for (const payment of payments) {
        if (payment.status === 'success') push({ kind: 'payment', at: payment.payment_date ?? payment.created_at, status: null, from_status: null, actor_name: null, detail: null })
    }
    for (const change of adminChanges) {
        const status = (change.changes?.booking_status ?? null) as { from?: BookingStatus; to?: BookingStatus } | null
        push({
            kind: 'admin_status_change',
            at: change.created_at,
            status: status?.to ?? null,
            from_status: status?.from ?? null,
            actor_name: change.actor_name,
            detail: trimmedOrNull(change.reason),
        })
    }
    push({ kind: 'completed', at: row.completed_at, status: BookingStatus.COMPLETED, from_status: null, actor_name: null, detail: null })
    history.sort((a, b) => a.at.localeCompare(b.at))
    // Última atualização: só quando é posterior a todos os eventos já conhecidos (senão repetiria um deles).
    const updatedAt = toIso(row.updated_at)
    const lastKnown = history[history.length - 1]?.at
    if (updatedAt && (!lastKnown || Date.parse(updatedAt) - Date.parse(lastKnown) > 1000)) {
        history.push({ kind: 'last_update', at: updatedAt, status: row.booking_status, from_status: null, actor_name: null, detail: null })
    }

    return {
        id: row.id,
        scheduled_at: toIso(row.scheduled_at),
        created_at: toIso(row.created_at),
        updated_at: updatedAt,
        completed_at: toIso(row.completed_at),
        provider_rejected_at: toIso(row.provider_rejected_at),
        booking_status: row.booking_status,
        customer_id: row.customer_id,
        customer_name: row.customer_name,
        customer_email: row.customer_email,
        customer_phone: trimmedOrNull(row.customer_phone),
        provider_user_id: row.provider_user_id,
        provider_name: row.provider_name,
        provider_email: row.provider_email,
        provider_phone: trimmedOrNull(row.provider_phone),
        service_name: row.service_name,
        pet_name: row.pet_name,
        price: toNumber(row.price),
        duration_minutes: toNumber(row.duration_minutes),
        travel_minutes: toNumber(row.travel_minutes),
        customer_location: trimmedOrNull(row.customer_location),
        tutor_products: trimmedOrNull(row.tutor_products),
        pet: row.pet_id ? {
            id: row.pet_id,
            name: row.pet_name ?? '',
            species: row.pet_species ?? '',
            breed: row.pet_breed ?? '',
            size: row.pet_size ?? '',
            age_years: toNumber(row.pet_age_years),
            weight_kg: toNumber(row.pet_weight_kg),
        } : null,
        payments,
        review: reviewRow ? {
            id: reviewRow.id,
            rating: Number(reviewRow.rating),
            comment: trimmedOrNull(reviewRow.comment),
            created_at: toIso(reviewRow.created_at),
        } : null,
        history,
    }
}
