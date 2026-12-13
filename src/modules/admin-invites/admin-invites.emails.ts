import { isLocalTestMode } from '../../config/runtime.config'
import { renderEmail, RenderedEmail, sendEmail } from '../../integrations/email/email'

export type InviteNoticeStatus = 'sent' | 'logged' | 'failed'

/** Validade do link do convite (AC-03). */
export const ADMIN_INVITE_TTL_DAYS = 7

/** Link público do convite no app (`/convite/:token`, tela fora da sessão). */
export const inviteLink = (token: string): string => {
    const base = (process.env.CLIENT_URL ?? '').replace(/\/+$/, '')
    return `${base}/convite/${token}`
}

export const adminInviteEmail = (name: string | null, link: string): RenderedEmail => renderEmail({
    subject: 'Convite para a equipe do Tio de Pet',
    preheader: 'Aceite o convite e crie sua senha para acessar a área de admin.',
    greetingName: name,
    blocks: [
        { type: 'paragraph', text: 'Você foi convidado para a equipe do Tio de Pet, com acesso à área de admin.' },
        { type: 'action', label: 'Aceitar o convite e criar minha senha', url: link },
        { type: 'note', text: `O link vale por ${ADMIN_INVITE_TTL_DAYS} dias e só pode ser usado uma vez.` },
        { type: 'note', text: 'Se você não esperava este convite, ignore este e-mail.' },
    ],
})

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
