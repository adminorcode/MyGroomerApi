import { PoolClient } from 'pg'
import { execute, sql } from '../../shared/db/drizzle'
import { users } from '../auth/user.table'
import { AdminAuditAction, AdminAuditKind, AdminAuditTargetType } from './admin-audit.actions'
import { adminAuditLog } from './admin-audit.table'
import { AdminAuditListQuery } from './admin-audit.schemas'

export type AdminAuditChanges = Record<string, unknown>

export type AdminAuditEntry = {
    actorId: string
    action: AdminAuditAction
    targetType: AdminAuditTargetType
    targetId: string
    reason?: string | null
    changes?: AdminAuditChanges | null
    kind?: AdminAuditKind
}

export type AdminAuditItem = {
    id: string
    actor_id: string | null
    actor_name: string
    action: string
    target_type: string
    target_id: string
    reason: string | null
    changes: AdminAuditChanges | null
    kind: AdminAuditKind
    created_at: string
}

type AuditRow = Omit<AdminAuditItem, 'created_at'> & { created_at: Date | string }

const toItem = (row: AuditRow): AdminAuditItem => ({ ...row, created_at: new Date(row.created_at).toISOString() })

/**
 * Função única do rastro (ticket 069). Chame com o `client` da transação da própria ação:
 * se o registro falhar, a exceção desfaz a ação (AC-02); se a ação falhar depois, o registro
 * também é desfeito. O nome do autor é copiado para o histórico continuar legível se a conta
 * for excluída. Autor inexistente é erro (e desfaz a ação).
 */
export const recordAdminAction = async (client: PoolClient, entry: AdminAuditEntry): Promise<AdminAuditItem> => {
    const reason = entry.reason?.trim() ? entry.reason.trim() : null
    const changes = entry.changes === undefined || entry.changes === null ? null : JSON.stringify(entry.changes)
    const result = await execute<AuditRow>(client, sql`
        INSERT INTO ${adminAuditLog} (actor_id, actor_name, action, target_type, target_id, reason, changes, kind)
        SELECT u.id, u.name, ${entry.action}, ${entry.targetType}, ${entry.targetId}, ${reason},
            ${changes}::jsonb, ${entry.kind ?? 'write'}
        FROM ${users} u
        WHERE u.id = ${entry.actorId}
        RETURNING id, actor_id, actor_name, action, target_type, target_id, reason, changes, kind, created_at
    `)
    const row = result.rows[0]
    if (!row) throw new Error('admin audit actor not found')
    return toItem(row)
}

type Comparable = Record<string, unknown>

/** Campos do retrato que mudaram, no formato `{ campo: { from, to } }`, usado em `changes` das edições. */
export const diffFields = <T extends Comparable>(before: T, after: T): AdminAuditChanges => {
    const changes: AdminAuditChanges = {}
    for (const field of Object.keys(before)) {
        const from = before[field] ?? null
        const to = after[field] ?? null
        if (from !== to) changes[field] = { from, to }
    }
    return changes
}

/** Edição que só liga ou desliga `is_active` vira ativar/desativar; o resto é `update`. */
export const updateActionFor = <A extends AdminAuditAction>(
    changes: AdminAuditChanges,
    actions: { update: A, activate: A, deactivate: A },
): A => {
    const fields = Object.keys(changes)
    if (fields.length !== 1 || fields[0] !== 'is_active') return actions.update
    return (changes.is_active as { to: unknown }).to === true ? actions.activate : actions.deactivate
}

export type AdminAuditPage = {
    items: AdminAuditItem[]
    page: number
    page_size: number
    total: number
}

/** Lista do rastro, mais recente primeiro (AC-04). Só leitura: não existe edição nem exclusão (AC-05). */
export const listAdminAuditLog = async (query: AdminAuditListQuery): Promise<AdminAuditPage> => {
    const { page, page_size: pageSize } = query
    const filter = sql`
        WHERE (${query.target_type ?? null}::text IS NULL OR l.target_type = ${query.target_type ?? null})
          AND (${query.target_id ?? null}::text IS NULL OR l.target_id = ${query.target_id ?? null})
          AND (${query.actor_id ?? null}::uuid IS NULL OR l.actor_id = ${query.actor_id ?? null}::uuid)
    `
    const total = await execute<{ total: number }>(undefined, sql`
        SELECT count(*)::int AS total FROM ${adminAuditLog} l ${filter}
    `)
    const rows = await execute<AuditRow>(undefined, sql`
        SELECT l.id, l.actor_id, COALESCE(u.name, l.actor_name) AS actor_name, l.action, l.target_type,
            l.target_id, l.reason, l.changes, l.kind, l.created_at
        FROM ${adminAuditLog} l
        LEFT JOIN ${users} u ON u.id = l.actor_id
        ${filter}
        ORDER BY l.created_at DESC, l.id DESC
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
    `)
    return { items: rows.rows.map(toItem), page, page_size: pageSize, total: total.rows[0]?.total ?? 0 }
}
