import { NextFunction, Request, Response } from 'express'
import { logger } from '../../config/logger.config'
import { AppError } from '../errors'

const bodyParserStatus: Record<string, number> = {
    'entity.too.large': 413,
    'entity.parse.failed': 400,
}

/** Status 4xx do erro, ou undefined quando é falha do servidor (5xx ou erro inesperado). */
const clientErrorStatus = (err: Error): number | undefined => {
    const status = err instanceof AppError
        ? err.statusCode
        : 'type' in err && typeof err.type === 'string' ? bodyParserStatus[err.type] : undefined
    return status !== undefined && status >= 400 && status < 500 ? status : undefined
}

export const errorHandler = (err: Error, _req: Request, res: Response, _next: NextFunction) => {
    // Erro do cliente (401 sem token, 404, validação...) é esperado: warn, sem stack trace,
    // para não inflar os erros no Grafana. Falha do servidor continua error com stack.
    const clientStatus = clientErrorStatus(err)
    if (clientStatus !== undefined) {
        logger.warn(err.message, { status: clientStatus })
    } else {
        logger.error(err.message, { stack: err.stack })
    }

    if ('type' in err && err.type === 'entity.too.large') {
        res.status(413).json({ message: 'Os anexos excedem o limite de envio. Use até 5 arquivos de no máximo 10 MB cada.' })
    } else if ('type' in err && err.type === 'entity.parse.failed') {
        res.status(400).json({ message: 'O conteúdo enviado é inválido.' })
    } else if (err instanceof AppError) {
        res.status(err.statusCode).json({
            message: err.message,
        })
    } else {
        res.status(500).json({
            message: 'Algo inesperado aconteceu.',
        })
    }
}
