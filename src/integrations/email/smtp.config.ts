import 'dotenv/config'
import { AppError } from '../../shared/errors'

/**
 * 073: envio por SMTP, com os valores da Hostinger como padrão.
 * Hostinger: `smtp.hostinger.com`, porta 465 com SSL ou 587 com STARTTLS. O usuário é o
 * endereço completo da caixa, e o remetente precisa ser essa mesma caixa (ou um alias dela).
 */
export const HOSTINGER_SMTP_HOST = 'smtp.hostinger.com'
export const HOSTINGER_SMTP_PORT = 465
export const MAIL_FROM_NAME = 'Tio de Pet'

export type SmtpConfig = {
    host: string
    port: number
    /** `true` na 465 (SSL direto); `false` na 587, que sobe para TLS com STARTTLS. */
    secure: boolean
    requireTLS: boolean
    auth: { user: string, pass: string }
    from: { name: string, address: string }
    replyTo: string | null
}

const env = (name: string): string => process.env[name]?.trim() ?? ''

/** Lê a configuração SMTP. Falha sem credenciais e nunca põe valores na mensagem de erro. */
export const smtpConfig = (): SmtpConfig => {
    const user = env('SMTP_USER')
    const pass = process.env.SMTP_PASS ?? ''
    if (!user || !pass) {
        throw new AppError('Email is not configured: set SMTP_USER and SMTP_PASS', 503)
    }

    const host = env('SMTP_HOST') || HOSTINGER_SMTP_HOST
    const rawPort = env('SMTP_PORT')
    const port = rawPort ? Number(rawPort) : HOSTINGER_SMTP_PORT
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
        throw new AppError('Email is not configured: SMTP_PORT must be a valid port', 503)
    }

    const rawSecure = env('SMTP_SECURE').toLowerCase()
    if (rawSecure && rawSecure !== 'true' && rawSecure !== 'false') {
        throw new AppError('Email is not configured: SMTP_SECURE must be true or false', 503)
    }
    const secure = rawSecure ? rawSecure === 'true' : port === 465
    // 465 só fala TLS direto e 587 só STARTTLS; a combinação trocada trava até o timeout.
    if ((port === 465 && !secure) || (port === 587 && secure)) {
        throw new AppError('Email is not configured: use SMTP_SECURE=true on port 465 and false on port 587', 503)
    }

    return {
        host,
        port,
        secure,
        requireTLS: !secure,
        auth: { user, pass },
        from: { name: env('MAIL_FROM_NAME') || MAIL_FROM_NAME, address: env('MAIL_FROM_ADDRESS') || user },
        replyTo: env('MAIL_REPLY_TO') || null,
    }
}

/**
 * Destinatário real do envio. Em produção, o próprio endereço.
 * Fora de produção, sempre `MAIL_REDIRECT_TO`, para nenhum usuário de teste receber e-mail;
 * sem esse valor, o envio é recusado.
 */
export const resolveRecipient = (email: string): string => {
    if (process.env.NODE_ENV === 'production') return email
    const redirect = env('MAIL_REDIRECT_TO')
    if (!redirect) {
        throw new AppError('Email redirect is not configured: set MAIL_REDIRECT_TO outside production', 503)
    }
    return redirect
}
