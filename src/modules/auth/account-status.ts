import { execute, sql } from '../../shared/db/drizzle'
import { users } from './user.table'

/** Mensagem do login recusado para conta suspensa (065, D05). */
export const SUSPENDED_LOGIN_MESSAGE =
    'Sua conta está suspensa. Enviamos um e-mail com o motivo; responda a esse e-mail se quiser contestar.'

/** Mensagem da sessão aberta cortada na requisição seguinte à suspensão (065, AC-03). */
export const SUSPENDED_SESSION_MESSAGE = 'Sua conta está suspensa. Entre de novo para ver os detalhes.'

/** Código estável no corpo do 401/403 para o app distinguir conta suspensa de token inválido. */
export const ACCOUNT_SUSPENDED_CODE = 'account_suspended'

/** Sessão emitida antes de o admin trocar o papel da conta (075): o app precisa entrar de novo. */
export const ROLE_CHANGED_SESSION_MESSAGE = 'O perfil da sua conta mudou. Entre de novo para continuar.'
export const SESSION_OUTDATED_CODE = 'session_outdated'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Consulta por chave primária usada pelo middleware a cada requisição autenticada.
 * Conta inexistente não é tratada aqui (mantém o comportamento anterior do token).
 */
export const isUserSuspended = async (userId: string | undefined): Promise<boolean> => {
    if (!userId || !UUID.test(userId)) return false
    const result = await execute<{ suspended: boolean }>(undefined, sql`
        SELECT (${users.suspended_at} IS NOT NULL) AS suspended FROM ${users} WHERE ${users.id} = ${userId}
    `)
    return result.rows[0]?.suspended === true
}

/**
 * Situação e papel atuais, numa só consulta por chave primária (065 + 075). Conta inexistente
 * devolve `null` e não é tratada aqui (mantém o comportamento anterior do token).
 */
export const readAccountState = async (userId: string | undefined): Promise<{ suspended: boolean, role: string } | null> => {
    if (!userId || !UUID.test(userId)) return null
    const result = await execute<{ suspended: boolean, role: string }>(undefined, sql`
        SELECT (${users.suspended_at} IS NOT NULL) AS suspended, ${users.role}::text AS role FROM ${users} WHERE ${users.id} = ${userId}
    `)
    return result.rows[0] ?? null
}
