import { Request, Response } from 'express'
import morgan from 'morgan'
import { logger } from '../../config/logger.config'
import { clientIp } from '../../config/rateLimit.config'

// 084 (AC-09): uma linha estruturada por requisição. Nunca a URL completa: a query string
// pode trazer segredos (o callback do Google traz `code`). `route` é o padrão do Express
// (ex.: /api/v1/bookings/:id), quando a requisição casou com uma rota.
type AccessLog = {
    method: string
    path: string
    route?: string
    status?: number
    duration_ms?: number
    content_length?: number
    user_agent?: string
    client_ip?: string
}

const pathOf = (req: Request) => (req.originalUrl || req.url || '').split('?')[0]

const segmentsOf = (value: string) => value.split('/').filter(Boolean)

// O log sai no `finish`, quando o Express já pode ter restaurado `req.baseUrl` (no caminho
// de erro ele volta a ''). Por isso o prefixo vem do próprio path: o padrão da rota casou
// com os últimos segmentos dele, então o que sobra antes é o prefixo dos routers.
const routeOf = (req: Request) => {
    const routePath = req.route?.path
    if (typeof routePath !== 'string') return undefined
    const routeSegments = segmentsOf(routePath)
    // Padrões com curinga ou trecho opcional não têm número fixo de segmentos.
    if (/[*{(]/.test(routePath)) return `/${[...segmentsOf(req.baseUrl || ''), ...routeSegments].join('/')}`
    const pathSegments = segmentsOf(pathOf(req))
    const prefix = pathSegments.slice(0, Math.max(0, pathSegments.length - routeSegments.length))
    return `/${[...prefix, ...routeSegments].join('/')}`
}

const toNumber = (value: string | undefined) => {
    if (value === undefined || value === '') return undefined
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
}

export const buildAccessLog = (
    tokens: morgan.TokenIndexer<Request, Response>,
    req: Request,
    res: Response,
): AccessLog => ({
    method: req.method,
    path: pathOf(req),
    route: routeOf(req),
    status: toNumber(tokens.status(req, res)),
    duration_ms: toNumber(tokens['response-time'](req, res)),
    content_length: toNumber(tokens.res(req, res, 'content-length')),
    user_agent: req.get('user-agent') || undefined,
    // Mesma regra do rate limit: cabeçalho do proxy de borda (RATE_LIMIT_CLIENT_IP_HEADER)
    // ou req.ip com o `trust proxy` de app.ts. Sem isso, seria o IP do cloudflared.
    client_ip: clientIp(req) || undefined,
})

const stream = {
    write: (message: string) => {
        try {
            logger.http('http_request', JSON.parse(message))
        } catch {
            logger.http('http_request')
        }
    },
}

const skip = (req: Request) => pathOf(req) === '/health'

export const morganMiddleware = morgan<Request, Response>(
    (tokens, req, res) => JSON.stringify(buildAccessLog(tokens, req, res)),
    { stream, skip },
)
