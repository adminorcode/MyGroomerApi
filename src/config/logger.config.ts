import winston from "winston";

const isDevelopment = process.env.NODE_ENV != 'production'

// 084 (AC-09): o único destino é o console. Em produção, JSON no stdout: o container não
// guarda arquivos (somem a cada deploy) e quem coleta é o Alloy, lendo o Docker.
// Com OpenTelemetry ligado, a instrumentação do winston acrescenta trace_id/span_id.
// Padrão `http` em produção para os acessos do morgan (logger.http) aparecerem.
const defaultLevel = isDevelopment ? 'debug' : 'http'
const configuredLevel = process.env.LOG_LEVEL?.trim().toLowerCase()
// Nível desconhecido faria o winston descartar tudo, inclusive os erros: usa o padrão.
const isKnownLevel = Boolean(configuredLevel && Object.prototype.hasOwnProperty.call(winston.config.npm.levels, configuredLevel))
const level = isKnownLevel ? configuredLevel! : defaultLevel

export const logger = winston.createLogger({
    level,
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.errors({stack: true}),
        winston.format.json()
    ),
    defaultMeta: {
        service: process.env.OTEL_SERVICE_NAME?.trim() || 'tiodepet-api',
        env: process.env.DEPLOY_ENV?.trim() || process.env.NODE_ENV || 'development',
    },
    transports: [
        isDevelopment
            // console transport - pretty format for development
            ? new winston.transports.Console({
                format: winston.format.combine(
                    winston.format.colorize(),
                    winston.format.timestamp({format: 'YYYY-MM-DD HH:mm:ss'}),
                    winston.format.printf(({timestamp, level, message, service: _service, env: _env, ...meta})=>{
                        return `${timestamp} [${level}]: ${message} ${
                            Object.keys(meta).length ? JSON.stringify(meta) : ''
                        }`
                    })
                )
            })
            : new winston.transports.Console(),
    ],
})

if (configuredLevel && !isKnownLevel) {
    logger.warn('Invalid LOG_LEVEL, using default', { log_level: configuredLevel, default_level: defaultLevel })
}
