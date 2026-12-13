/**
 * 073: modelo padrão dos e-mails do Tio de Pet — cabeçalho com a marca, corpo e rodapé.
 *
 * Os e-mails são montados com blocos de texto puro; o modelo escapa tudo e gera também a
 * versão em texto (multipart/alternative), que melhora a entrega e serve leitores sem HTML.
 * HTML de e-mail: tabelas, estilos inline e largura máxima de 600 px, sem imagens externas
 * (muitos clientes bloqueiam imagens), cores do design system v1.1 (tema claro).
 */

export const EMAIL_BRAND_NAME = 'Tio de Pet'
export const EMAIL_TAGLINE = 'Cuidado para o seu pet, no conforto de casa'

/** Cores de `React App/design-system/tokens/colors.ts`. */
export const EMAIL_COLORS = {
    action: '#C42D6F',
    link: '#B01256',
    canvas: '#F7F3F1',
    surface: '#FFFFFF',
    band: '#FBF1EC',
    text: '#492F35',
    textSecondary: '#60595B',
    inverse: '#FFFFFF',
    border: '#E6DEDA',
} as const

const FONT = "Arial, 'Helvetica Neue', Helvetica, sans-serif"

export type EmailBlock =
    | { type: 'paragraph', text: string }
    /** Par rótulo/valor em destaque, como "Motivo: …". */
    | { type: 'field', label: string, value: string }
    /** Botão principal; o endereço também aparece por extenso, para quando o botão não abrir. */
    | { type: 'action', label: string, url: string }
    /** Texto secundário, menor (validade do link, "ignore se não foi você"). */
    | { type: 'note', text: string }

export type EmailContent = {
    subject: string
    /** Resumo que o cliente de e-mail mostra ao lado do assunto. */
    preheader: string
    /** Nome para "Olá, Nome."; `null` usa só "Olá.". */
    greetingName: string | null
    blocks: EmailBlock[]
}

export type RenderedEmail = { subject: string, html: string, text: string }

export const escapeHtml = (value: string): string => value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

/** Só http(s) vira link; outro esquema (javascript:, data:) ou caminho relativo sai como texto, sem `href`. */
const isSafeUrl = (url: string): boolean => /^https?:\/\//i.test(url)

const greeting = (name: string | null): string => {
    const trimmed = name?.trim()
    return trimmed ? `Olá, ${trimmed}.` : 'Olá.'
}

const paragraphStyle = `margin:0 0 16px 0;font-family:${FONT};font-size:16px;line-height:24px;color:${EMAIL_COLORS.text};`
const noteStyle = `margin:0 0 12px 0;font-family:${FONT};font-size:13px;line-height:20px;color:${EMAIL_COLORS.textSecondary};`

const renderBlockHtml = (block: EmailBlock): string => {
    switch (block.type) {
        case 'paragraph':
            return `<p style="${paragraphStyle}">${escapeHtml(block.text)}</p>`
        case 'field':
            return `<p style="${paragraphStyle}background-color:${EMAIL_COLORS.band};border-left:4px solid ${EMAIL_COLORS.action};padding:12px 16px;">`
                + `<strong>${escapeHtml(block.label)}:</strong> ${escapeHtml(block.value)}</p>`
        case 'action': {
            const url = escapeHtml(block.url)
            if (!isSafeUrl(block.url)) {
                return `<p style="${paragraphStyle}"><strong>${escapeHtml(block.label)}:</strong> ${url}</p>`
            }
            return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px 0;"><tr>`
                + `<td align="center" bgcolor="${EMAIL_COLORS.action}" style="border-radius:8px;">`
                + `<a href="${url}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:16px;font-weight:bold;line-height:20px;color:${EMAIL_COLORS.inverse};text-decoration:none;border-radius:8px;">${escapeHtml(block.label)}</a>`
                + `</td></tr></table>`
                + `<p style="${noteStyle}">Se o botão não abrir, copie e cole este endereço no navegador:<br>`
                + `<a href="${url}" target="_blank" style="color:${EMAIL_COLORS.link};word-break:break-all;">${url}</a></p>`
        }
        case 'note':
            return `<p style="${noteStyle}">${escapeHtml(block.text)}</p>`
    }
}

const renderBlockText = (block: EmailBlock): string => {
    switch (block.type) {
        case 'paragraph':
        case 'note':
            return block.text
        case 'field':
            return `${block.label}: ${block.value}`
        case 'action':
            return `${block.label}: ${block.url}`
    }
}

const footerLines = (year: number): string[] => [
    `${EMAIL_BRAND_NAME} — ${EMAIL_TAGLINE}.`,
    `Você recebeu este e-mail por causa da sua conta no ${EMAIL_BRAND_NAME}.`,
    `© ${year} ${EMAIL_BRAND_NAME}`,
]

export const renderEmail = (content: EmailContent, now: Date = new Date()): RenderedEmail => {
    const year = now.getFullYear()
    const hello = greeting(content.greetingName)
    const body = [`<p style="${paragraphStyle}">${escapeHtml(hello)}</p>`, ...content.blocks.map(renderBlockHtml)].join('\n')
    const footer = footerLines(year)
        .map(line => `<p style="margin:0 0 6px 0;font-family:${FONT};font-size:12px;line-height:18px;color:${EMAIL_COLORS.textSecondary};">${escapeHtml(line)}</p>`)
        .join('\n')

    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(content.subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:${EMAIL_COLORS.canvas};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(content.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${EMAIL_COLORS.canvas};">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">
<tr><td data-email-section="header" align="left" bgcolor="${EMAIL_COLORS.action}" style="background-color:${EMAIL_COLORS.action};padding:20px 32px;border-radius:12px 12px 0 0;">
<p style="margin:0;font-family:${FONT};font-size:22px;line-height:28px;font-weight:bold;color:${EMAIL_COLORS.inverse};">${EMAIL_BRAND_NAME}</p>
<p style="margin:4px 0 0 0;font-family:${FONT};font-size:13px;line-height:18px;color:${EMAIL_COLORS.inverse};">${escapeHtml(EMAIL_TAGLINE)}</p>
</td></tr>
<tr><td data-email-section="body" bgcolor="${EMAIL_COLORS.surface}" style="background-color:${EMAIL_COLORS.surface};padding:32px;border-left:1px solid ${EMAIL_COLORS.border};border-right:1px solid ${EMAIL_COLORS.border};">
${body}
<p style="${paragraphStyle}margin-bottom:0;">Equipe ${EMAIL_BRAND_NAME}</p>
</td></tr>
<tr><td data-email-section="footer" bgcolor="${EMAIL_COLORS.band}" style="background-color:${EMAIL_COLORS.band};padding:20px 32px;border:1px solid ${EMAIL_COLORS.border};border-radius:0 0 12px 12px;">
${footer}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`

    const text = [
        EMAIL_BRAND_NAME,
        '',
        hello,
        '',
        ...content.blocks.flatMap(block => [renderBlockText(block), '']),
        `Equipe ${EMAIL_BRAND_NAME}`,
        '',
        '--',
        ...footerLines(year),
    ].join('\n')

    return { subject: content.subject, html, text }
}
