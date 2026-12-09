import { execute, sql } from '../../shared/db/drizzle'
import { users } from './user.table'

/** Mensagem do login recusado para conta suspensa (065, D05). */
export const SUSPENDED_LOGIN_MESSAGE =
    'Sua conta está suspensa. Enviamos um e-mail com o motivo; responda a esse e-mail se quiser contestar.'

/** Mensagem da sessão aberta cortada na requisição seguinte à suspensão (065, AC-03). */
export const SUSPENDED_SESSION_MESSAGE = 'Sua conta está suspensa. Entre de novo para ver os detalhes.'

/** Código estável no corpo do 401/403 para o app distinguir conta suspensa de token inválido. */
export const ACCOUNT_SUSPENDED_CODE = 'account_suspended'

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
