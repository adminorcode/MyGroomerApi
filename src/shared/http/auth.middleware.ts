import { NextFunction, Request, Response } from 'express'
import { verifyToken } from '../auth/jwt'
import { AppError } from '../errors'
import {
    ACCOUNT_SUSPENDED_CODE,
    readAccountState,
    ROLE_CHANGED_SESSION_MESSAGE,
    SESSION_OUTDATED_CODE,
    SUSPENDED_SESSION_MESSAGE,
} from '../../modules/auth/account-status'

/**
 * Valida o token e, desde o 065, confere a situação da conta: a sessão aberta de uma conta
 * suspensa perde o acesso na requisição seguinte (401 com `code: account_suspended`).
 * Desde o 075, também corta a sessão cujo papel no token difere do papel atual da conta
 * (troca de papel pelo admin): 401 com `code: session_outdated`.
 * Custo: uma consulta por chave primária em `users` por requisição autenticada.
 */
export const authenticate = async (req: Request, res: Response, next: NextFunction) => {
    const token = req.headers.authorization

    if (!token || !token.startsWith('Bearer ')) {
        throw new AppError('Token inválido', 401)
    }

    const parsedToken = token.split(' ')[1]

    let user: ReturnType<typeof verifyToken>
    try {
        user = verifyToken(parsedToken)
    } catch {
        res.status(401).json({ message: 'Token inválido' })
        return
    }

    const state = await readAccountState(user.id)
    if (state?.suspended) {
        res.status(401).json({ message: SUSPENDED_SESSION_MESSAGE, code: ACCOUNT_SUSPENDED_CODE })
        return
    }
    if (state && user.role && state.role !== user.role) {
        res.status(401).json({ message: ROLE_CHANGED_SESSION_MESSAGE, code: SESSION_OUTDATED_CODE })
        return
    }

    req.user = user
    next()
}
