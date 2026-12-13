import { PoolClient } from 'pg'
import { CACHE_KEYS } from '../../constants'
import { logger } from '../../config/logger.config'
import { deleteCache } from '../../shared/cache/cache'
import { execute, sql } from '../../shared/db/drizzle'
import { withTransaction } from '../../shared/db/transaction'
import { AppError } from '../../shared/errors'
import { ProviderVerificationDecision, sendProviderVerificationDecisionEmail } from '../../integrations/email/email'
import { users } from '../auth/user.table'
import { ADMIN_AUDIT_ACTIONS, ADMIN_AUDIT_TARGETS } from '../admin-audit/admin-audit.actions'
import { recordAdminAction } from '../admin-audit/admin-audit.service'
import {
    providerGalleryPhotos,
    providerRegistrationAttachments,
    providerRegistrations,
    providerServices,
    providerVerificationRequests,
    providers,
} from './provider.table'
import { VerificationListQuery } from './verification.schemas'

/** Mensagem do envio sem a foto do documento (062, AC-01). */
export const IDENTITY_DOCUMENT_MISSING = 'Envie a foto do RG ou da CNH no cadastro antes de enviar para validação.'

export type VerificationStatus = 'not_submitted' | 'pending' | 'approved' | 'changes_requested'

export type VerificationSituation = {
    status: VerificationStatus
    submitted_at: string | null
    decided_at: string | null
    reason: string | null
}

type RequestRow = {
    id: string
    provider_id: string
    status: 'pending' | 'approved' | 'changes_requested'
    submitted_at: Date | string
    submitted_by: string | null
    decided_at: Date | string | null
    decided_by: string | null
    reason: string | null
    notice_status: string | null
    notice_recorded_at: Date | string | null
}

const iso = (value: Date | string | null | undefined): string | null =>
    value === null || value === undefined ? null : new Date(value).toISOString()

const requestColumns = sql`
    r.id, r.provider_id, r.status, r.submitted_at, r.submitted_by, r.decided_at, r.decided_by,
    r.reason, r.notice_status, r.notice_recorded_at
`

const latestRequest = async (client: PoolClient | undefined, providerId: string): Promise<RequestRow | null> => {
    const result = await execute<RequestRow>(client, sql`
        SELECT ${requestColumns} FROM ${providerVerificationRequests} r
        WHERE r.provider_id = ${providerId}
        ORDER BY r.submitted_at DESC, r.id DESC
        LIMIT 1
    `)
    return result.rows[0] ?? null
}

/** Situação mostrada ao profissional: o pedido aberto vence; sem ele, vale `is_verified` e depois a última devolução. */
const situationOf = (isVerified: boolean, latest: RequestRow | null): VerificationSituation => {
    if (latest?.status === 'pending') {
        return { status: 'pending', submitted_at: iso(latest.submitted_at), decided_at: null, reason: null }
    }
    if (isVerified) {
        const approved = latest?.status === 'approved' ? latest : null
        return {
            status: 'approved',
            submitted_at: iso(approved?.submitted_at),
            decided_at: iso(approved?.decided_at),
            reason: null,
        }
    }
    if (latest?.status === 'changes_requested') {
        return {
            status: 'changes_requested',
            submitted_at: iso(latest.submitted_at),
            decided_at: iso(latest.decided_at),
            reason: latest.reason,
        }
    }
    return { status: 'not_submitted', submitted_at: null, decided_at: null, reason: null }
}

const providerOfUser = async (client: PoolClient | undefined, userId: string, lock: boolean) => {
    const result = await execute<{ id: string, is_verified: boolean | null }>(client, lock
        ? sql`SELECT ${providers.id} AS id, ${providers.is_verified} AS is_verified FROM ${providers} WHERE ${providers.user_id} = ${userId} FOR UPDATE`
        : sql`SELECT ${providers.id} AS id, ${providers.is_verified} AS is_verified FROM ${providers} WHERE ${providers.user_id} = ${userId}`)
    const provider = result.rows[0]
    if (!provider) throw new AppError('Perfil profissional não encontrado.', 404)
    return provider
}

export const readVerification = async (userId: string): Promise<VerificationSituation> => {
    const provider = await providerOfUser(undefined, userId, false)
    return situationOf(provider.is_verified === true, await latestRequest(undefined, provider.id))
}

/**
 * Envia o cadastro para validação (AC-01). Idempotente: com pedido aberto, devolve o mesmo;
 * já aprovado e sem pedido aberto, devolve a aprovação. A linha do profissional é bloqueada
 * para serializar envios simultâneos; o índice único parcial é a última barreira.
 */
export const submitVerification = async (userId: string): Promise<{ created: boolean, situation: VerificationSituation }> =>
    withTransaction(async client => {
        const provider = await providerOfUser(client, userId, true)
        const isVerified = provider.is_verified === true
        const latest = await latestRequest(client, provider.id)
        if (latest?.status === 'pending' || isVerified) {
            return { created: false, situation: situationOf(isVerified, latest) }
        }
        const registration = await execute<{ status: string }>(client, sql`
            SELECT ${providerRegistrations.status} AS status FROM ${providerRegistrations}
            WHERE ${providerRegistrations.provider_id} = ${provider.id}
        `)
        if (registration.rows[0]?.status !== 'completed') {
            throw new AppError('Conclua o cadastro profissional antes de enviar para validação.', 409)
        }
        // Ticket 062 (D11): a foto do RG ou da CNH é obrigatória para enviar. A quantidade de fotos
        // da galeria não bloqueia (D12) e "Certificações ou formação" é opcional (D13).
        const identity = await execute(client, sql`
            SELECT 1 FROM ${providerRegistrationAttachments}
            WHERE ${providerRegistrationAttachments.provider_id} = ${provider.id}
              AND ${providerRegistrationAttachments.kind} = 'identity_document'
            LIMIT 1
        `)
        if (!identity.rowCount) {
            throw new AppError(IDENTITY_DOCUMENT_MISSING, 409)
        }
        const inserted = await execute<RequestRow>(client, sql`
            INSERT INTO ${providerVerificationRequests} AS r (provider_id, status, submitted_by)
            VALUES (${provider.id}, 'pending', ${userId})
            RETURNING ${requestColumns}
        `)
        return { created: true, situation: situationOf(false, inserted.rows[0]) }
    })

export type AdminVerificationItem = {
    id: string
    provider_id: string
    provider_name: string
    provider_email: string
    status: RequestRow['status']
    submitted_at: string
    submitted_by: string | null
    decided_at: string | null
    decided_by: string | null
    reason: string | null
    notice_status: string | null
    notice_recorded_at: string | null
    /** 062: nome de quem decidiu (nulo se pendente ou se a conta saiu). */
    decided_by_name: string | null
    /** 062: tipos de profissional do cadastro, por nome. */
    professional_types: string[]
    /** 062: fotos de trabalhos na galeria do perfil público (D12: não bloqueia). */
    gallery_photo_count: number
    /** 062: se o cadastro tem a foto do RG/CNH. */
    has_identity_document: boolean
}

type AdminRow = RequestRow & {
    provider_name: string
    provider_email: string
    decided_by_name: string | null
    professional_types: string[] | null
    gallery_photo_count: number | string | null
    has_identity_document: boolean | null
}

const toAdminItem = (row: AdminRow): AdminVerificationItem => ({
    id: row.id,
    provider_id: row.provider_id,
    provider_name: row.provider_name,
    provider_email: row.provider_email,
    status: row.status,
    submitted_at: iso(row.submitted_at)!,
    submitted_by: row.submitted_by,
    decided_at: iso(row.decided_at),
    decided_by: row.decided_by,
    reason: row.reason,
    notice_status: row.notice_status,
    notice_recorded_at: iso(row.notice_recorded_at),
    decided_by_name: row.decided_by_name ?? null,
    professional_types: row.professional_types ?? [],
    gallery_photo_count: Number(row.gallery_photo_count ?? 0),
    has_identity_document: row.has_identity_document === true,
})

const adminSelect = sql`
    SELECT ${requestColumns}, u.name AS provider_name, u.email AS provider_email, d.name AS decided_by_name,
        ARRAY(
            SELECT pt.name FROM provider_professional_types ppt
            INNER JOIN professional_types pt ON pt.id = ppt.professional_type_id
            WHERE ppt.provider_id = r.provider_id
            ORDER BY pt.name
        ) AS professional_types,
        (SELECT count(*)::int FROM ${providerGalleryPhotos} g WHERE g.provider_id = r.provider_id) AS gallery_photo_count,
        EXISTS (
            SELECT 1 FROM ${providerRegistrationAttachments} a
            WHERE a.provider_id = r.provider_id AND a.kind = 'identity_document'
        ) AS has_identity_document
    FROM ${providerVerificationRequests} r
    INNER JOIN ${providers} p ON p.id = r.provider_id
    INNER JOIN ${users} u ON u.id = p.user_id
    LEFT JOIN ${users} d ON d.id = r.decided_by
`

/** Lista para a equipe. Sem `status`, devolve o histórico completo (AC-05). */
export const listVerificationRequests = async (query: VerificationListQuery): Promise<AdminVerificationItem[]> => {
    const result = await execute<AdminRow>(undefined, sql`
        ${adminSelect}
        WHERE (${query.status ?? null}::text IS NULL OR r.status = ${query.status ?? null})
          AND (${query.provider_id ?? null}::uuid IS NULL OR r.provider_id = ${query.provider_id ?? null}::uuid)
        ORDER BY r.submitted_at ${query.status === 'pending' ? sql`ASC` : sql`DESC`}, r.id
    `)
    return result.rows.map(toAdminItem)
}

const readAdminItem = async (requestId: string): Promise<AdminVerificationItem> => {
    const result = await execute<AdminRow>(undefined, sql`
        ${adminSelect} WHERE r.id = ${requestId}
    `)
    return toAdminItem(result.rows[0])
}

const recordNotice = async (requestId: string, decision: ProviderVerificationDecision, email: string, name: string, reason: string | null) => {
    let status: 'sent' | 'logged' | 'failed'
    try {
        status = await sendProviderVerificationDecisionEmail(email, name, decision, reason)
    } catch (error) {
        status = 'failed'
        logger.error('provider verification notice failed', { request_id: requestId, error })
    }
    if (status === 'logged') {
        logger.info('provider verification notice recorded without sending (local mode)', { request_id: requestId, decision })
    }
    await execute(undefined, sql`
        UPDATE ${providerVerificationRequests}
        SET notice_status = ${status}, notice_recorded_at = now()
        WHERE ${providerVerificationRequests.id} = ${requestId}
    `)
}

const clearSearchCache = async (providerId: string) => {
    const services = await execute<{ service_id: string }>(undefined, sql`
        SELECT ${providerServices.service_id} AS service_id FROM ${providerServices}
        WHERE ${providerServices.provider_id} = ${providerId} AND ${providerServices.service_id} IS NOT NULL
    `)
    await Promise.all(services.rows.map(row => deleteCache(CACHE_KEYS.SERVICE_PROVIDERS(row.service_id))))
}

/**
 * Decisão da equipe (AC-03). Aprovar concede `is_verified`. Devolver exige motivo, retira
 * `is_verified` e volta o cadastro para `draft`, para que o profissional o conclua de novo
 * antes de reenviar. O aviso por e-mail sai depois do commit e fica registrado no pedido (AC-04).
 */
export const decideVerification = async (
    adminId: string,
    requestId: string,
    decision: ProviderVerificationDecision,
    reason: string | null,
): Promise<AdminVerificationItem> => {
    const decided = await withTransaction(async client => {
        const current = await execute<RequestRow>(client, sql`
            SELECT ${requestColumns} FROM ${providerVerificationRequests} r WHERE r.id = ${requestId} FOR UPDATE
        `)
        const request = current.rows[0]
        if (!request) throw new AppError('Pedido de validação não encontrado.', 404)
        if (request.status !== 'pending') throw new AppError('Este pedido de validação já foi decidido.', 409)

        await execute(client, sql`
            UPDATE ${providerVerificationRequests}
            SET status = ${decision}, decided_at = now(), decided_by = ${adminId},
                reason = ${decision === 'changes_requested' ? reason : null}
            WHERE ${providerVerificationRequests.id} = ${requestId}
        `)
        await execute(client, sql`
            UPDATE ${providers} SET is_verified = ${decision === 'approved'}, updated_at = now()
            WHERE ${providers.id} = ${request.provider_id}
        `)
        if (decision === 'changes_requested') {
            await execute(client, sql`
                UPDATE ${providerRegistrations} SET status = 'draft', updated_at = now()
                WHERE ${providerRegistrations.provider_id} = ${request.provider_id}
            `)
        }
        await recordAdminAction(client, {
            actorId: adminId,
            action: decision === 'approved' ? ADMIN_AUDIT_ACTIONS.VERIFICATION_APPROVE : ADMIN_AUDIT_ACTIONS.VERIFICATION_RETURN,
            targetType: ADMIN_AUDIT_TARGETS.PROVIDER_VERIFICATION_REQUEST,
            targetId: requestId,
            reason: decision === 'changes_requested' ? reason : null,
            changes: {
                provider_id: request.provider_id,
                status: { from: request.status, to: decision },
                is_verified: { to: decision === 'approved' },
                ...(decision === 'changes_requested' ? { registration_status: { to: 'draft' } } : {}),
            },
        })
        const owner = await execute<{ name: string, email: string }>(client, sql`
            SELECT u.name, u.email FROM ${providers} p INNER JOIN ${users} u ON u.id = p.user_id
            WHERE p.id = ${request.provider_id}
        `)
        return { providerId: request.provider_id, owner: owner.rows[0] }
    })

    await clearSearchCache(decided.providerId)
    if (decided.owner) await recordNotice(requestId, decision, decided.owner.email, decided.owner.name, reason)
    return readAdminItem(requestId)
}

export type AdminAttachmentMeta = {
    id: string
    name: string
    mime_type: string
    size: number
    kind: 'evidence' | 'identity_document'
    created_at: string
}

export type AdminVerificationDetail = {
    request: AdminVerificationItem
    registration: {
        name: string
        email: string
        phone_number: string
        document: string
        experience: string
        certifications: string
        status: 'draft' | 'completed' | 'not_started'
        updated_at: string | null
        professional_types: string[]
    }
    /** Metadados da foto do RG/CNH. O conteúdo só sai pela rota do anexo, que grava a leitura (D04). */
    identity_document: AdminAttachmentMeta | null
    evidence: AdminAttachmentMeta[]
    gallery: { id: string }[]
    gallery_photo_count: number
    /** Pedidos e decisões do profissional, do mais recente para o mais antigo. */
    history: AdminVerificationItem[]
}

/**
 * Detalhe do pedido para a equipe (062, AC-05): dados enviados no cadastro, anexos (só metadados),
 * fotos da galeria e o histórico de pedidos e decisões do profissional.
 */
export const readVerificationDetail = async (requestId: string): Promise<AdminVerificationDetail> => {
    const found = await execute<AdminRow>(undefined, sql`${adminSelect} WHERE r.id = ${requestId}`)
    const row = found.rows[0]
    if (!row) throw new AppError('Pedido de validação não encontrado.', 404)
    const request = toAdminItem(row)

    const registration = await execute<{
        name: string, email: string, phone_number: string, document: string, experience: string,
        certifications: string, status: 'draft' | 'completed', updated_at: Date | string,
    }>(undefined, sql`
        SELECT name, email, phone_number, document, experience, certifications, status, updated_at
        FROM ${providerRegistrations} WHERE ${providerRegistrations.provider_id} = ${request.provider_id}
    `)
    const reg = registration.rows[0]

    const attachments = await execute<Omit<AdminAttachmentMeta, 'created_at'> & { created_at: Date | string }>(undefined, sql`
        SELECT id, name, mime_type, size, kind, created_at FROM ${providerRegistrationAttachments}
        WHERE ${providerRegistrationAttachments.provider_id} = ${request.provider_id}
        ORDER BY created_at, id
    `)
    const files = attachments.rows.map(file => ({ ...file, size: Number(file.size), created_at: iso(file.created_at)! }))

    const gallery = await execute<{ id: string }>(undefined, sql`
        SELECT ${providerGalleryPhotos.id} AS id FROM ${providerGalleryPhotos}
        WHERE ${providerGalleryPhotos.provider_id} = ${request.provider_id}
        ORDER BY ${providerGalleryPhotos.created_at}, ${providerGalleryPhotos.id}
    `)

    return {
        request,
        registration: {
            name: reg?.name || request.provider_name,
            email: reg?.email || request.provider_email,
            phone_number: reg?.phone_number ?? '',
            document: reg?.document ?? '',
            experience: reg?.experience ?? '',
            certifications: reg?.certifications ?? '',
            status: reg?.status ?? 'not_started',
            updated_at: iso(reg?.updated_at),
            professional_types: request.professional_types,
        },
        identity_document: files.find(file => file.kind === 'identity_document') ?? null,
        evidence: files.filter(file => file.kind === 'evidence'),
        gallery: gallery.rows,
        gallery_photo_count: gallery.rows.length,
        history: await listVerificationRequests({ provider_id: request.provider_id }),
    }
}

export type AdminAttachmentContent = { name: string, mimeType: string, content: Buffer }

/**
 * Abre um anexo do cadastro do pedido (062, AC-06 e D04). Só a rota de admin chama. A leitura é
 * gravada no rastro (`kind: 'read'`) na mesma transação curta, antes de devolver o conteúdo:
 * se o registro falhar, o anexo não sai.
 */
export const readVerificationAttachment = async (
    adminId: string,
    requestId: string,
    attachmentId: string,
): Promise<AdminAttachmentContent> => withTransaction(async client => {
    const found = await execute<{ id: string, provider_id: string, name: string, mime_type: string, kind: string, content: Buffer }>(client, sql`
        SELECT a.id, a.provider_id, a.name, a.mime_type, a.kind, a.content
        FROM ${providerVerificationRequests} r
        INNER JOIN ${providerRegistrationAttachments} a ON a.provider_id = r.provider_id
        WHERE r.id = ${requestId} AND a.id = ${attachmentId}
    `)
    const file = found.rows[0]
    if (!file) throw new AppError('Anexo não encontrado neste pedido.', 404)
    await recordAdminAction(client, {
        actorId: adminId,
        action: ADMIN_AUDIT_ACTIONS.VERIFICATION_ATTACHMENT_READ,
        targetType: ADMIN_AUDIT_TARGETS.PROVIDER_REGISTRATION_ATTACHMENT,
        targetId: file.id,
        kind: 'read',
        changes: { request_id: requestId, provider_id: file.provider_id, attachment_kind: file.kind, name: file.name },
    })
    return { name: file.name, mimeType: file.mime_type, content: file.content }
})

/** Foto da galeria do profissional do pedido, para a equipe avaliar o portfólio (062, AC-05, D03). */
export const readVerificationGalleryPhoto = async (requestId: string, photoId: string): Promise<{ mimeType: string, content: Buffer }> => {
    const found = await execute<{ mime_type: string, content: Buffer }>(undefined, sql`
        SELECT g.mime_type, g.content
        FROM ${providerVerificationRequests} r
        INNER JOIN ${providerGalleryPhotos} g ON g.provider_id = r.provider_id
        WHERE r.id = ${requestId} AND g.id = ${photoId}
    `)
    const photo = found.rows[0]
    if (!photo) throw new AppError('Foto não encontrada.', 404)
    return { mimeType: photo.mime_type, content: photo.content }
}
