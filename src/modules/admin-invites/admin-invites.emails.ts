import { isLocalTestMode } from '../../config/runtime.config'
import { sendEmail } from '../../integrations/email/email'

export type InviteNoticeStatus = 'sent' | 'logged' | 'failed'

/** Validade do link do convite (AC-03). */
export const ADMIN_INVITE_TTL_DAYS = 7

const escapeHtml = (value: string) => value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

/** Link público do convite no app (`/convite/:token`, tela fora da sessão). */
export const inviteLink = (token: string): string => {
    const base = (process.env.CLIENT_URL ?? '').replace(/\/+$/, '')
    return `${base}/convite/${token}`
}

export const adminInviteEmail = (name: string | null, link: string) => {
    const greeting = name ? `<p>Olá, ${escapeHtml(name)}.</p>` : '<p>Olá.</p>'
    return {
        subject: 'Convite para a equipe do Tio de Pet',
        html: `
            ${greeting}
            <p>Você foi convidado para a equipe do Tio de Pet, com acesso à área de admin.</p>
            <p><a href="${escapeHtml(link)}">Aceitar o convite e criar minha senha</a></p>
            <p>Se o link acima não abrir, copie e abra este endereço:</p>
            <p>${escapeHtml(link)}</p>
            <p>O link vale por ${ADMIN_INVITE_TTL_DAYS} dias e só pode ser usado uma vez.</p>
            <p>Se você não esperava este convite, ignore este e-mail.</p>
        `,
    }
}

export type LocalInviteEmail = { to: string, subject: string, link: string, created_at: string }

/**
 * Registro dos convites no modo local (AC-05). `sendEmail` não envia nada com `LOCAL_TEST_MODE=true`;
 * o convite fica aqui, só em memória do processo, para o e2e ler o link por
 * `GET /admin/invites/local-outbox` (admin; 404 fora do modo local). Fora do modo local nada é guardado.
 */
const LOCAL_OUTBOX_MAX = 50
const localOutbox: LocalInviteEmail[] = []

export const readLocalInviteOutbox = (email?: string): LocalInviteEmail[] => {
    const items = email ? localOutbox.filter(item => item.to === email) : localOutbox
    return [...items].reverse()
}

/** `logged` no modo local (registrado, sem envio), `sent` quando o provedor aceitou, `failed` em erro do provedor. */
export const sendAdminInviteEmail = async (email: string, name: string | null, token: string): Promise<InviteNoticeStatus> => {
    const link = inviteLink(token)
    const content = adminInviteEmail(name, link)
    try {
        await sendEmail(email, content)
    } catch {
        return 'failed'
    }
    if (!isLocalTestMode()) return 'sent'
    localOutbox.push({ to: email, subject: content.subject, link, created_at: new Date().toISOString() })
    if (localOutbox.length > LOCAL_OUTBOX_MAX) localOutbox.splice(0, localOutbox.length - LOCAL_OUTBOX_MAX)
    return 'logged'
}
