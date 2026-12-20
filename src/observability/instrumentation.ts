// 084 (AC-10, AC-11, AC-12): OpenTelemetry da API.
// Carregado com `node --require ./dist/observability/instrumentation.js dist/server.js`,
// antes do Express e do `pg`, senão a auto-instrumentação não consegue fazer o patch.
// Liga somente com OTEL_EXPORTER_OTLP_ENDPOINT definido; sem ele, é no-op (local e testes).
// Os logs continuam saindo pelo stdout (o Alloy lê o Docker); aqui só traces e métricas.
import { readFileSync } from 'fs'
import { join } from 'path'
import type { IncomingMessage } from 'http'
// Só tipos no topo: os pacotes do SDK (centenas de módulos) são carregados em createSdk,
// para o caminho desligado não pagar esse custo de boot e memória.
import type { NodeSDK } from '@opentelemetry/sdk-node'

const METRIC_EXPORT_INTERVAL_MS = 30_000
// Abaixo do prazo do `docker stop` (10 s) para o flush não virar SIGKILL.
const SHUTDOWN_TIMEOUT_MS = 5_000
// Ainda incubado nas convenções semânticas; o nome é o que Tempo/Grafana esperam.
const ATTR_DEPLOYMENT_ENVIRONMENT = 'deployment.environment'

let sdk: NodeSDK | undefined

const readServiceVersion = () => {
    try {
        // dist/observability -> raiz do pacote (o package.json vai para a imagem).
        const pkg = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8'))
        return typeof pkg.version === 'string' ? pkg.version : 'unknown'
    } catch {
        return 'unknown'
    }
}

const isHealthCheck = (request: IncomingMessage) => (request.url || '').split('?')[0] === '/health'

export const REDACTED = 'REDACTED'

type SpanLike = { setAttribute(key: string, value: string): unknown, attributes?: Record<string, unknown> }

/**
 * Tira a query string dos atributos `url.query`/`url.full` de um span HTTP. A lista padrão
 * da instrumentação só mascara assinaturas de nuvem: o callback do Google traz `code`/`state`
 * e as chamadas à Geoapify levam `apiKey` e o endereço do usuário na query.
 */
export const redactUrlAttributes = (span: SpanLike) => {
    const attributes = span.attributes
    if (!attributes) return
    if (typeof attributes['url.query'] === 'string') span.setAttribute('url.query', REDACTED)
    const full = attributes['url.full']
    if (typeof full === 'string' && full.includes('?')) span.setAttribute('url.full', `${full.split('?')[0]}?${REDACTED}`)
}

export const isObservabilityEnabled = (env: NodeJS.ProcessEnv = process.env) =>
    Boolean(env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim())

/** Inicia o SDK. Retorna `false` (sem efeito) quando não há endpoint OTLP. */
export const startObservability = (env: NodeJS.ProcessEnv = process.env): boolean => {
    if (!isObservabilityEnabled(env)) return false
    if (sdk) return true

    try {
        sdk = createSdk(env)
        sdk.start()
    } catch (error) {
        // Telemetria nunca impede a API de subir.
        sdk = undefined
        process.stderr.write(`OpenTelemetry disabled: ${error instanceof Error ? error.message : String(error)}\n`)
        return false
    }

    // Um listener de SIGTERM substitui o encerramento padrão. Depois do flush, se ninguém
    // mais trata o sinal (o server.ts não trata hoje), sai com o código do SIGTERM (143).
    // Reenviar o sinal não serve: no container o node é PID 1 e o kernel ignora o reenvio.
    process.once('SIGTERM', () => {
        void stopObservability().finally(() => {
            if (process.listenerCount('SIGTERM') === 0) process.exit(143)
        })
    })
    return true
}

const createSdk = (env: NodeJS.ProcessEnv): NodeSDK => {
    const { NodeSDK } = require('@opentelemetry/sdk-node') as typeof import('@opentelemetry/sdk-node')
    const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node') as typeof import('@opentelemetry/auto-instrumentations-node')
    const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-proto') as typeof import('@opentelemetry/exporter-trace-otlp-proto')
    const { OTLPMetricExporter } = require('@opentelemetry/exporter-metrics-otlp-proto') as typeof import('@opentelemetry/exporter-metrics-otlp-proto')
    const { PeriodicExportingMetricReader } = require('@opentelemetry/sdk-metrics') as typeof import('@opentelemetry/sdk-metrics')
    const { defaultResource, resourceFromAttributes } = require('@opentelemetry/resources') as typeof import('@opentelemetry/resources')
    const { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } = require('@opentelemetry/semantic-conventions') as typeof import('@opentelemetry/semantic-conventions')

    // OTEL_SERVICE_NAME e OTEL_RESOURCE_ATTRIBUTES, quando definidos, prevalecem
    // (o detector de ambiente do SDK é aplicado por cima deste resource).
    const resource = defaultResource().merge(resourceFromAttributes({
        [ATTR_SERVICE_NAME]: env.OTEL_SERVICE_NAME?.trim() || 'tiodepet-api',
        [ATTR_SERVICE_VERSION]: readServiceVersion(),
        [ATTR_DEPLOYMENT_ENVIRONMENT]: env.DEPLOY_ENV?.trim() || env.NODE_ENV || 'development',
    }))

    return new NodeSDK({
        resource,
        // Endpoint, protocolo e cabeçalhos vêm das variáveis OTEL_EXPORTER_OTLP_*.
        traceExporter: new OTLPTraceExporter(),
        metricReaders: [new PeriodicExportingMetricReader({
            exporter: new OTLPMetricExporter(),
            exportIntervalMillis: METRIC_EXPORT_INTERVAL_MS,
        })],
        // Sem exportação de logs por OTLP: duplicaria no Loki o que já sai no stdout.
        logRecordProcessors: [],
        instrumentations: [getNodeAutoInstrumentations({
            '@opentelemetry/instrumentation-fs': { enabled: false },
            '@opentelemetry/instrumentation-dns': { enabled: false },
            // O Express 5 roda sobre o pacote `router`, que a instrumentação do express já
            // cobre; a do router duplicaria cada middleware como "middleware - patched".
            '@opentelemetry/instrumentation-router': { enabled: false },
            '@opentelemetry/instrumentation-http': {
                ignoreIncomingRequestHook: isHealthCheck,
                // Entradas e saídas (axios usa http/https).
                requestHook: span => redactUrlAttributes(span as unknown as SpanLike),
            },
            // fetch (Geoapify): mesma regra.
            '@opentelemetry/instrumentation-undici': {
                requestHook: span => redactUrlAttributes(span as unknown as SpanLike),
            },
            // Só correlação (trace_id/span_id no JSON); o envio de logs fica desligado.
            '@opentelemetry/instrumentation-winston': { disableLogSending: true },
        })],
    })
}

export const stopObservability = async () => {
    const current = sdk
    sdk = undefined
    if (!current) return
    let timer: NodeJS.Timeout | undefined
    try {
        await Promise.race([
            current.shutdown(),
            new Promise<void>(resolve => { timer = setTimeout(resolve, SHUTDOWN_TIMEOUT_MS) }),
        ])
    } catch {
        // Falha ao exportar no encerramento não pode travar o shutdown da API.
    } finally {
        if (timer) clearTimeout(timer)
    }
}

startObservability()
