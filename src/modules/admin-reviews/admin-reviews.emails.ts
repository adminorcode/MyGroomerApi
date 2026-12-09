import { isLocalTestMode } from '../../config/runtime.config'
import { sendEmail } from '../../integrations/email/email'
import { HIDE_REASON_LABEL, HideReason } from './admin-reviews.schemas'

const escapeHtml = (value: string) => value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

/** Aviso ao autor da avaliação oculta (066, AC-05): o motivo de D06, sem a observação interna. */
export const reviewHiddenEmail = (name: string, providerName: string, reason: HideReason) => ({
    subject: 'Sua avaliação no Tio de Pet foi ocultada',
    html: `
        <p>Olá, ${escapeHtml(name)}.</p>
        <p>Nossa equipe ocultou a avaliação que você deixou para ${escapeHtml(providerName)}. Ela não aparece mais no perfil do profissional e não conta na nota dele.</p>
        <p><strong>Motivo:</strong> ${escapeHtml(HIDE_REASON_LABEL[reason])}.</p>
        <p>Nossa política não permite ofensas, dados pessoais ou conteúdo sem relação com o atendimento. A nota e o texto que você escreveu não foram alterados.</p>
        <p>Se achar que houve engano, responda a este e-mail. Nossa equipe lê cada resposta.</p>
    `,
})

/** `logged` no modo local (o e-mail não sai), `sent` quando o provedor aceitou o envio. */
export const sendReviewHiddenEmail = async (
    email: string,
    name: string,
    providerName: string,
    reason: HideReason,
): Promise<'sent' | 'logged'> => {
    await sendEmail(email, reviewHiddenEmail(name, providerName, reason))
    return isLocalTestMode() ? 'logged' : 'sent'
}
