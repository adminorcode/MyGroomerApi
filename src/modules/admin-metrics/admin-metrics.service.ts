import { execute, sql } from '../../shared/db/drizzle'
import { AppError } from '../../shared/errors'

/**
 * Ticket 068: indicadores do beta por semana (segunda a domingo, America/Sao_Paulo).
 * Tudo é calculado no banco; o app só exibe (AC-02). Definições em
 * `Plans/060-admin-area/068-beta-metrics/BACKEND.md`.
 */

const TIMEZONE = 'America/Sao_Paulo'
const AREA_LIMIT = 20
const SEARCH_LOG_MIGRATION = '031_search_log.sql'

/**
 * Início do registro de buscas: quando a migration 031 foi aplicada. Fica em `schema_migrations`,
 * que sobrevive a resets de dados. Sem esse registro (banco montado à mão), vale o dia da busca mais antiga.
 */
const readTrackingStart = async (): Promise<string | null> => {
    const registry = await execute<{ present: boolean }>(undefined, sql`SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present`)
    if (registry.rows[0]?.present) {
        const applied = await execute<{ started_on: string }>(undefined, sql`
            SELECT to_char((applied_at AT TIME ZONE ${TIMEZONE})::date, 'YYYY-MM-DD') AS started_on
            FROM schema_migrations WHERE name = ${SEARCH_LOG_MIGRATION}
        `)
        if (applied.rows[0]) return applied.rows[0].started_on
    }
    const oldest = await execute<{ started_on: string | null }>(undefined, sql`
        SELECT to_char(MIN(searched_on), 'YYYY-MM-DD') AS started_on FROM search_log
    `)
    return oldest.rows[0]?.started_on ?? null
}

type WeekLabel = 'current' | 'previous'

type WeekRow = {
    label: WeekLabel
    requests_created: number
    accepted: number
    rejected: number
    acceptance_percent: number | null
    median_days: string | number | null
    first_request_providers: number
    first_request_without_submission: number
    searches: number
    searches_without_result: number
    tracked: boolean
    partially_tracked: boolean
}

type AreaRow = {
    area_kind: 'neighborhood' | 'city' | 'unknown'
    area: string | null
    city: string | null
    searches: number
}

export type WeekMetrics = {
    requests_created: number
    acceptance: { rate_percent: number | null, accepted: number, answered: number }
    time_to_first_request: { median_days: number | null, providers: number, without_submission: number }
    searches: { tracked: boolean, partially_tracked: boolean, total: number, without_result: number }
}

export type AdminMetrics = {
    timezone: string
    week: { start: string, end: string, is_current: boolean }
    previous_week: { start: string, end: string }
    next_week_start: string | null
    current_week_start: string
    current: WeekMetrics
    previous: WeekMetrics
    active_providers: { count: number, as_of: string }
    searches_tracking_started_on: string | null
    without_result_by_area: AreaRow[]
}

const toWeek = (row: WeekRow): WeekMetrics => ({
    requests_created: row.requests_created,
    acceptance: {
        rate_percent: row.acceptance_percent,
        accepted: row.accepted,
        answered: row.accepted + row.rejected,
    },
    time_to_first_request: {
        median_days: row.median_days === null ? null : Number(row.median_days),
        providers: row.first_request_providers,
        without_submission: row.first_request_without_submission,
    },
    searches: {
        tracked: row.tracked,
        partially_tracked: row.partially_tracked,
        total: row.searches,
        without_result: row.searches_without_result,
    },
})

export const readAdminMetrics = async (week?: string): Promise<AdminMetrics> => {
    const calendar = await execute<{
        week_start: string
        week_end: string
        previous_start: string
        previous_end: string
        next_start: string | null
        current_start: string
        is_future: boolean
        is_current: boolean
    }>(undefined, sql`
        WITH base AS (
            SELECT date_trunc('week', now() AT TIME ZONE ${TIMEZONE})::date AS current_start
        ), chosen AS (
            SELECT COALESCE(${week ?? null}::date, current_start) AS week_start, current_start FROM base
        )
        SELECT
            to_char(week_start, 'YYYY-MM-DD') AS week_start,
            to_char(week_start + 6, 'YYYY-MM-DD') AS week_end,
            to_char(week_start - 7, 'YYYY-MM-DD') AS previous_start,
            to_char(week_start - 1, 'YYYY-MM-DD') AS previous_end,
            CASE WHEN week_start < current_start THEN to_char(week_start + 7, 'YYYY-MM-DD') END AS next_start,
            to_char(current_start, 'YYYY-MM-DD') AS current_start,
            week_start > current_start AS is_future,
            week_start = current_start AS is_current
        FROM chosen
    `)
    const days = calendar.rows[0]
    if (days.is_future) throw new AppError('A semana escolhida ainda não começou.', 400)

    const trackingStart = await readTrackingStart()
    const [weeks, areas, active] = await Promise.all([
        execute<WeekRow>(undefined, sql`
            WITH weeks AS (
                SELECT label, start_on,
                    (start_on::timestamp AT TIME ZONE ${TIMEZONE}) AS starts_at,
                    ((start_on + 7)::timestamp AT TIME ZONE ${TIMEZONE}) AS ends_at
                FROM (VALUES ('current', ${days.week_start}::date), ('previous', ${days.previous_start}::date)) AS w(label, start_on)
            ),
            requests AS (
                SELECT w.label,
                    COUNT(b.id)::int AS requests_created,
                    COUNT(b.id) FILTER (
                        WHERE b.provider_rejected_at IS NULL
                          AND b.booking_status IN ('confirmed', 'en_route', 'in_progress', 'completed')
                    )::int AS accepted,
                    COUNT(b.id) FILTER (WHERE b.provider_rejected_at IS NOT NULL)::int AS rejected
                FROM weeks w
                LEFT JOIN bookings b ON b.created_at >= w.starts_at AND b.created_at < w.ends_at
                GROUP BY w.label
            ),
            first_requests AS (
                SELECT ps.provider_id, MIN(b.created_at) AS first_at
                FROM bookings b
                JOIN provider_services ps ON ps.id = b.provider_service_id
                WHERE ps.provider_id IS NOT NULL
                GROUP BY ps.provider_id
            ),
            submissions AS (
                SELECT provider_id, MIN(submitted_at) AS submitted_at
                FROM provider_verification_requests
                GROUP BY provider_id
            ),
            onboarding AS (
                SELECT w.label,
                    ROUND((percentile_cont(0.5) WITHIN GROUP (
                        ORDER BY EXTRACT(EPOCH FROM (f.first_at - s.submitted_at)) / 86400.0
                    ) FILTER (WHERE s.submitted_at <= f.first_at))::numeric, 1) AS median_days,
                    COUNT(f.provider_id) FILTER (WHERE s.submitted_at <= f.first_at)::int AS first_request_providers,
                    COUNT(f.provider_id) FILTER (WHERE s.submitted_at IS NULL OR s.submitted_at > f.first_at)::int AS first_request_without_submission
                FROM weeks w
                LEFT JOIN first_requests f ON f.first_at >= w.starts_at AND f.first_at < w.ends_at
                LEFT JOIN submissions s ON s.provider_id = f.provider_id
                GROUP BY w.label
            ),
            tracking AS (
                SELECT ${trackingStart}::date AS started_on WHERE ${trackingStart}::date IS NOT NULL
            ),
            searches AS (
                SELECT w.label,
                    COUNT(l.id)::int AS searches,
                    COUNT(l.id) FILTER (WHERE NOT l.has_result)::int AS searches_without_result
                FROM weeks w
                LEFT JOIN search_log l ON l.searched_on >= w.start_on AND l.searched_on < w.start_on + 7
                GROUP BY w.label
            )
            SELECT w.label,
                r.requests_created, r.accepted, r.rejected,
                CASE WHEN r.accepted + r.rejected > 0
                    THEN ROUND(100.0 * r.accepted / (r.accepted + r.rejected))::int
                END AS acceptance_percent,
                o.median_days, o.first_request_providers, o.first_request_without_submission,
                s.searches, s.searches_without_result,
                COALESCE((SELECT started_on < w.start_on + 7 FROM tracking), false) AS tracked,
                COALESCE((SELECT started_on > w.start_on AND started_on < w.start_on + 7 FROM tracking), false) AS partially_tracked
            FROM weeks w
            JOIN requests r USING (label)
            JOIN onboarding o USING (label)
            JOIN searches s USING (label)
        `),
        execute<AreaRow>(undefined, sql`
            SELECT area_kind, area, city, COUNT(*)::int AS searches
            FROM search_log
            WHERE searched_on >= ${days.week_start}::date
              AND searched_on < ${days.week_start}::date + 7
              AND NOT has_result
            GROUP BY area_kind, area, city
            ORDER BY searches DESC, (area_kind = 'unknown'), area, city
            LIMIT ${AREA_LIMIT}
        `),
        execute<{ count: number, as_of: Date | string }>(undefined, sql`
            SELECT COUNT(*)::int AS count, now() AS as_of
            FROM providers p
            WHERE EXISTS (SELECT 1 FROM provider_services ps WHERE ps.provider_id = p.id AND ps.is_active)
              AND EXISTS (SELECT 1 FROM provider_weekdays d WHERE d.provider_id = p.id)
        `),
    ])

    const byLabel = new Map(weeks.rows.map(row => [row.label, row]))
    return {
        timezone: TIMEZONE,
        week: { start: days.week_start, end: days.week_end, is_current: days.is_current },
        previous_week: { start: days.previous_start, end: days.previous_end },
        next_week_start: days.next_start,
        current_week_start: days.current_start,
        current: toWeek(byLabel.get('current')!),
        previous: toWeek(byLabel.get('previous')!),
        active_providers: { count: active.rows[0].count, as_of: new Date(active.rows[0].as_of).toISOString() },
        searches_tracking_started_on: trackingStart,
        without_result_by_area: areas.rows,
    }
}
