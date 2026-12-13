import { isLocalTestMode } from '../../config/runtime.config'
import { renderEmail, RenderedEmail, sendEmail } from '../../integrations/email/email'
import { HIDE_REASON_LABEL, HideReason } from './admin-reviews.schemas'

/** Aviso ao autor da avaliação oculta (066, AC-05): o motivo de D06, sem a observação interna. */
export const reviewHiddenEmail = (name: string, providerName: string, reason: HideReason): RenderedEmail => renderEmail({
    subject: 'Sua avaliação no Tio de Pet foi ocultada',
    preheader: `Nossa equipe ocultou a avaliação que você deixou para ${providerName}.`,
    greetingName: name,
    blocks: [
        { type: 'paragraph', text: `Nossa equipe ocultou a avaliação que você deixou para ${providerName}. Ela não aparece mais no perfil do profissional e não conta na nota dele.` },
        { type: 'field', label: 'Motivo', value: `${HIDE_REASON_LABEL[reason]}.` },
        { type: 'paragraph', text: 'Nossa política não permite ofensas, dados pessoais ou conteúdo sem relação com o atendimento. A nota e o texto que você escreveu não foram alterados.' },
        { type: 'paragraph', text: 'Se achar que houve engano, responda a este e-mail. Nossa equipe lê cada resposta.' },
    ],
})

/** `logged` no modo local (o e-mail não sai), `sent` quando o servidor SMTP aceitou o envio. */
export const sendReviewHiddenEmail = async (
    email: string,
    name: string,
    providerName: string,
    reason: HideReason,
): Promise<'sent' | 'logged'> => {
    await sendEmail(email, reviewHiddenEmail(name, providerName, reason))
    return isLocalTestMode() ? 'logged' : 'sent'
}
