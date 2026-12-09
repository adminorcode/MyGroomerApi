/**
 * Nomes estáveis do rastro do admin (ticket 069). Ficam gravados no banco: nunca renomeie
 * um valor existente; acrescente novos. Formato `<domínio>.<objeto>.<verbo>` em minúsculas.
 */
export const ADMIN_AUDIT_ACTIONS = {
    CATEGORY_CREATE: 'catalog.category.create',
    CATEGORY_UPDATE: 'catalog.category.update',
    CATEGORY_ACTIVATE: 'catalog.category.activate',
    CATEGORY_DEACTIVATE: 'catalog.category.deactivate',
    CATEGORY_DELETE: 'catalog.category.delete',
    SERVICE_CREATE: 'catalog.service.create',
    SERVICE_UPDATE: 'catalog.service.update',
    SERVICE_ACTIVATE: 'catalog.service.activate',
    SERVICE_DEACTIVATE: 'catalog.service.deactivate',
    SERVICE_DELETE: 'catalog.service.delete',
    PROFESSIONAL_TYPE_CREATE: 'professional_type.create',
    PROFESSIONAL_TYPE_UPDATE: 'professional_type.update',
    PROFESSIONAL_TYPE_ACTIVATE: 'professional_type.activate',
    PROFESSIONAL_TYPE_DEACTIVATE: 'professional_type.deactivate',
    PROFESSIONAL_TYPE_DELETE: 'professional_type.delete',
    VERIFICATION_APPROVE: 'verification.approve',
    VERIFICATION_RETURN: 'verification.return',
    BOOKING_STATUS_CHANGE: 'booking.status.change',
    // 065 — usuários e suspensão.
    USER_SUSPEND: 'user.account.suspend',
    USER_REACTIVATE: 'user.account.reactivate',
    // 067 — denúncias: decisões da equipe sobre uma denúncia.
    REPORT_ARCHIVE: 'report.abuse.archive',
    REPORT_CONCLUDE: 'report.abuse.conclude',
    REPORT_SUSPEND_ACCOUNT: 'report.abuse.suspend_account',
} as const

export type AdminAuditAction = typeof ADMIN_AUDIT_ACTIONS[keyof typeof ADMIN_AUDIT_ACTIONS]

/** Tipos de alvo. Mesmo cuidado: valores gravados, só acrescente. */
export const ADMIN_AUDIT_TARGETS = {
    CATEGORY: 'category',
    SERVICE: 'service',
    PROFESSIONAL_TYPE: 'professional_type',
    PROVIDER_VERIFICATION_REQUEST: 'provider_verification_request',
    BOOKING: 'booking',
    // 065 — conta de usuário (tutor ou profissional); `target_id` é `users.id`.
    USER: 'user',
    // 067 — denúncia; `target_id` é `abuse_reports.id`.
    ABUSE_REPORT: 'abuse_report',
} as const

export type AdminAuditTargetType = typeof ADMIN_AUDIT_TARGETS[keyof typeof ADMIN_AUDIT_TARGETS]

export type AdminAuditKind = 'write' | 'read'
