import { isLocalTestMode } from '../../config/runtime.config'
import { renderEmail, RenderedEmail, sendEmail } from '../../integrations/email/email'

export type AccountNoticeKind = 'suspended' | 'reactivated'

/** Aviso ao usuário (065, AC-05): motivo e, na suspensão, a defesa por resposta ao e-mail (D05). */
export const accountStatusEmail = (name: string, kind: AccountNoticeKind, reason: string): RenderedEmail => {
    if (kind === 'suspended') {
        return renderEmail({
            subject: 'Sua conta no Tio de Pet foi suspensa',
            preheader: 'Nossa equipe suspendeu sua conta. Veja o motivo e como responder.',
            greetingName: name,
            blocks: [
                { type: 'paragraph', text: 'Nossa equipe suspendeu sua conta no Tio de Pet. Enquanto a suspensão durar, você não consegue entrar no app.' },
                { type: 'field', label: 'Motivo', value: reason },
                { type: 'paragraph', text: 'Se quiser se defender ou explicar o que aconteceu, responda a este e-mail. Nossa equipe lê cada resposta e retorna por aqui.' },
                { type: 'paragraph', text: 'Os atendimentos que já estavam combinados não foram alterados; a equipe vai tratar cada um com você.' },
            ],
        })
    }
    return renderEmail({
        subject: 'Sua conta no Tio de Pet foi reativada',
        preheader: 'Você já pode entrar no app de novo.',
        greetingName: name,
        blocks: [
            { type: 'paragraph', text: 'Nossa equipe reativou sua conta no Tio de Pet. Você já pode entrar no app de novo.' },
            { type: 'field', label: 'Motivo', value: reason },
        ],
    })
}

/** `logged` no modo local (o e-mail não sai), `sent` quando o servidor SMTP aceitou o envio. */
export const sendAccountStatusEmail = async (
    email: string,
    name: string,
    kind: AccountNoticeKind,
    reason: string,
): Promise<'sent' | 'logged'> => {
    await sendEmail(email, accountStatusEmail(name, kind, reason))
    return isLocalTestMode() ? 'logged' : 'sent'
}
