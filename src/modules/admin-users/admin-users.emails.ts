import { isLocalTestMode } from '../../config/runtime.config'
import { sendEmail } from '../../integrations/email/email'

const escapeHtml = (value: string) => value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

export type AccountNoticeKind = 'suspended' | 'reactivated'

/** Aviso ao usuário (065, AC-05): motivo e, na suspensão, a defesa por resposta ao e-mail (D05). */
export const accountStatusEmail = (name: string, kind: AccountNoticeKind, reason: string) => {
    const greeting = `<p>Olá, ${escapeHtml(name)}.</p>`
    const motive = `<p><strong>Motivo:</strong> ${escapeHtml(reason)}</p>`
    if (kind === 'suspended') {
        return {
            subject: 'Sua conta no Tio de Pet foi suspensa',
            html: `
                ${greeting}
                <p>Nossa equipe suspendeu sua conta no Tio de Pet. Enquanto a suspensão durar, você não consegue entrar no app.</p>
                ${motive}
                <p>Se quiser se defender ou explicar o que aconteceu, responda a este e-mail. Nossa equipe lê cada resposta e retorna por aqui.</p>
                <p>Os atendimentos que já estavam combinados não foram alterados; a equipe vai tratar cada um com você.</p>
            `,
        }
    }
    return {
        subject: 'Sua conta no Tio de Pet foi reativada',
        html: `
            ${greeting}
            <p>Nossa equipe reativou sua conta no Tio de Pet. Você já pode entrar no app de novo.</p>
            ${motive}
        `,
    }
}

/** `logged` no modo local (o e-mail não sai), `sent` quando o provedor aceitou o envio. */
export const sendAccountStatusEmail = async (
    email: string,
    name: string,
    kind: AccountNoticeKind,
    reason: string,
): Promise<'sent' | 'logged'> => {
    await sendEmail(email, accountStatusEmail(name, kind, reason))
    return isLocalTestMode() ? 'logged' : 'sent'
}
