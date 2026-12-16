import type { Request } from 'express'
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { isLocalTestMode } from './runtime.config';

const DEFAULT_GENERAL_MAX = 1000

/**
 * Cabeçalho com o IP real do cliente, definido pelo proxy de borda (ex.: `cf-connecting-ip`
 * do Cloudflare). Atrás de Cloudflare Tunnel + Traefik, `req.ip` é o IP do cloudflared e
 * todos os usuários dividiriam a mesma cota. Só ligue quando a API for alcançável apenas
 * por esse proxy: fora dele, o cabeçalho pode ser forjado.
 */
const clientIpHeader = (): string | undefined =>
    process.env.RATE_LIMIT_CLIENT_IP_HEADER?.trim().toLowerCase() || undefined

export const clientIp = (req: Request): string => {
    const header = clientIpHeader()
    if (header) {
        const raw = req.headers[header]
        const value = (Array.isArray(raw) ? raw[0] : raw)?.split(',')[0]?.trim()
        if (value) return value
    }
    return req.ip ?? req.socket.remoteAddress ?? ''
}

// IPv6 agrupado por /56 (padrão da lib), para um bloco não escapar do limite.
export const rateLimitKey = (req: Request): string => ipKeyGenerator(clientIp(req))

export const generalMax = (): number => {
    if (isLocalTestMode()) return 10000
    const configured = Number(process.env.RATE_LIMIT_GENERAL_MAX)
    return Number.isInteger(configured) && configured > 0 ? configured : DEFAULT_GENERAL_MAX
}

// general rate limit - all routes
export const generalLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 min, por cliente
    max: generalMax,
    keyGenerator: rateLimitKey,
    skip: (req) => req.path === '/api/v1/payments/webhook',
    message:{
        success: false,
        message: 'Too many requests, please try again later'
    },
    standardHeaders: true,
    legacyHeaders: false
})

// strict rate limit - login and register
export const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 mins
    max: () => isLocalTestMode() ? 1000 : 10,
    keyGenerator: rateLimitKey,
    message:{
        success: false,
        message: 'Too many attempts, please try again in 15 minutes'
    },
    standardHeaders: true,
    legacyHeaders: false
})
