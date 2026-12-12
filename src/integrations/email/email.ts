import nodemailer, { Transporter } from 'nodemailer'
import { createHash } from 'node:crypto'
import type SMTPTransport from 'nodemailer/lib/smtp-transport'
import { logger } from '../../config/logger.config'
import { isLocalTestMode } from '../../config/runtime.config'
import { AppError } from '../../shared/errors'
import { renderEmail, RenderedEmail } from './layout'
import { resolveRecipient, SmtpConfig, smtpConfig } from './smtp.config'

export { escapeHtml, renderEmail } from './layout'
export type { EmailBlock, EmailContent, RenderedEmail } from './layout'

/** Mensagem do nodemailer: remetente da caixa autenticada, HTML e texto no mesmo envio. */
export const buildMailMessage = (config: SmtpConfig, to: string, content: RenderedEmail) => ({
    from: { name: config.from.name, address: config.from.address },
    to,
    ...(config.replyTo ? { replyTo: config.replyTo } : {}),
    subject: content.subject,
    html: content.html,
    text: content.text,
})

export const createSmtpTransport = (config: SmtpConfig): Transporter<SMTPTransport.SentMessageInfo> => nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: config.requireTLS,
    auth: config.auth,
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
})

type SmtpTransporter = Pick<Transporter<SMTPTransport.SentMessageInfo>, 'sendMail'>

let transportFactory: (config: SmtpConfig) => SmtpTransporter = createSmtpTransport
let cached: { key: string, transport: SmtpTransporter } | null = null

/** Só para testes: troca o transporte (ex.: servidor falso) e limpa o cache. */
export const setEmailTransportFactoryForTests = (factory: ((config: SmtpConfig) => SmtpTransporter) | null) => {
    transportFactory = factory ?? createSmtpTransport
    cached = null
}

const transportFor = (config: SmtpConfig): SmtpTransporter => {
    // A senha entra na chave só como hash: trocar credencial no mesmo processo recria o transporte.
    const secret = createHash('sha256').update(config.auth.pass).digest('hex').slice(0, 16)
    const key = [config.host, config.port, config.secure, config.requireTLS, config.auth.user, secret].join('|')
    if (!cached || cached.key !== key) cached = { key, transport: transportFactory(config) }
    return cached.transport
}

/**
 * Envia um e-mail já montado pelo modelo padrão (`renderEmail`).
 * No modo local nada sai e nenhuma credencial é exigida.
 */
export const sendEmail = async (email: string, content: RenderedEmail): Promise<{ id: string }> => {
    if (isLocalTestMode()) return { id: 'local-test-email-not-sent' }
    const config = smtpConfig()
    const to = resolveRecipient(email)
    try {
        const info = await transportFor(config).sendMail(buildMailMessage(config, to, content))
        return { id: info.messageId }
    } catch (error) {
        // Só campos sem credencial nem endereço: código, resposta numérica e comando SMTP.
        const { code, responseCode, command } = error as { code?: string, responseCode?: number, command?: string }
        logger.error('Failed to send email via SMTP', { code: code ?? 'unknown', responseCode, command })
        throw new AppError('Failed to send email', 500)
    }
}

const clientUrl = (path: string): string => `${(process.env.CLIENT_URL ?? '').replace(/\/+$/, '')}${path}`

export const passwordResetEmail = (token: string): RenderedEmail => renderEmail({
    subject: 'Redefinir senha do Tio de Pet',
    preheader: 'Use o link para criar uma nova senha. Ele expira em 24 horas.',
    greetingName: null,
    blocks: [
        { type: 'paragraph', text: 'Você pediu uma nova senha da sua conta Tio de Pet.' },
        { type: 'action', label: 'Redefinir senha', url: clientUrl(`/reset-password?token=${encodeURIComponent(token)}`) },
        { type: 'note', text: 'Este link expira em 24 horas.' },
        { type: 'note', text: 'Se você não pediu isso, ignore este e-mail.' },
    ],
})

export const emailVerificationEmail = (token: string): RenderedEmail => renderEmail({
    subject: 'Confirme seu e-mail no Tio de Pet',
    preheader: 'Confirme que este e-mail é seu para usar o Tio de Pet.',
    greetingName: null,
    blocks: [
        { type: 'paragraph', text: 'Confirme que este e-mail é seu para usar o Tio de Pet.' },
        { type: 'action', label: 'Confirmar e-mail', url: clientUrl(`/verify-email?token=${encodeURIComponent(token)}`) },
        { type: 'note', text: 'Este link expira em 24 horas.' },
        { type: 'note', text: 'Se você não pediu isso, ignore este e-mail.' },
    ],
})

export const sendPasswordResetEmail = async (email: string, token: string) => {
    await sendEmail(email, passwordResetEmail(token))
}

export const sendEmailVerificationToken = async (token: string, email: string) => {
    await sendEmail(email, emailVerificationEmail(token))
}

export type ProviderVerificationDecision = 'approved' | 'changes_requested'

/** Aviso da decisão da equipe sobre o cadastro profissional (plano 058). Sem prazo no texto (AC-06). */
export const providerVerificationDecisionEmail = (
    name: string,
    decision: ProviderVerificationDecision,
    reason: string | null,
): RenderedEmail => {
    if (decision === 'approved') {
        return renderEmail({
            subject: 'Seu cadastro foi aprovado',
            preheader: 'Nossa equipe aprovou seu cadastro no Tio de Pet.',
            greetingName: name,
            blocks: [
                { type: 'paragraph', text: 'Nossa equipe revisou seus dados e aprovou seu cadastro no Tio de Pet.' },
                { type: 'paragraph', text: 'O selo Verificado já aparece no seu perfil.' },
            ],
        })
    }
    return renderEmail({
        subject: 'Seu cadastro precisa de ajustes',
        preheader: 'Nossa equipe encontrou um ponto para ajustar no seu cadastro.',
        greetingName: name,
        blocks: [
            { type: 'paragraph', text: 'Nossa equipe revisou seus dados e encontrou um ponto para ajustar no seu cadastro.' },
            { type: 'field', label: 'Motivo', value: reason ?? '' },
            { type: 'paragraph', text: 'Ajuste os dados no app e envie o cadastro de novo para validação.' },
        ],
    })
}

/** Retorna `logged` no modo local, em que o e-mail não sai, e `sent` quando o servidor SMTP aceitou o envio. */
export const sendProviderVerificationDecisionEmail = async (
    email: string,
    name: string,
    decision: ProviderVerificationDecision,
    reason: string | null,
): Promise<'sent' | 'logged'> => {
    await sendEmail(email, providerVerificationDecisionEmail(name, decision, reason))
    return isLocalTestMode() ? 'logged' : 'sent'
}
