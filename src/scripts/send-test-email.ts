/**
 * 073: teste manual da caixa SMTP (Hostinger). Lê `.env` e, por cima, `.env.local` (fora do Git),
 * confere a conexão e manda um e-mail de teste no modelo padrão.
 *
 *   npm run email:test                      → envia para MAIL_REDIRECT_TO (ou para a própria caixa)
 *   npm run email:test -- --to voce@x.com   → envia para o endereço informado
 *
 * Ignora LOCAL_TEST_MODE de propósito: é a única forma de enviar de verdade no ambiente local.
 * Nunca mostra a senha; em erro, mostra só código, resposta numérica e comando SMTP.
 */
import path from 'node:path'
import dotenv from 'dotenv'
import { buildMailMessage, createSmtpTransport, renderEmail } from '../integrations/email/email'
import { smtpConfig } from '../integrations/email/smtp.config'

const root = path.resolve(__dirname, '../..')
dotenv.config({ path: path.join(root, '.env'), quiet: true })
dotenv.config({ path: path.join(root, '.env.local'), override: true, quiet: true })

const argTo = (): string | null => {
    const index = process.argv.indexOf('--to')
    return index >= 0 ? process.argv[index + 1]?.trim() || null : null
}

const hint = (code?: string, responseCode?: number): string => {
    if (code === 'EAUTH' || responseCode === 535) return 'Usuário ou senha recusados. SMTP_USER deve ser o endereço completo da caixa.'
    if (responseCode === 553 || responseCode === 550) return 'Remetente recusado. MAIL_FROM_ADDRESS precisa ser a própria caixa (ou um alias dela).'
    if (code === 'ETIMEDOUT' || code === 'ESOCKET' || code === 'ECONNECTION' || code === 'ECONNREFUSED') {
        return 'Sem conexão com o servidor. A porta pode estar bloqueada na rede: tente SMTP_PORT=587.'
    }
    return 'Confira as variáveis SMTP_* em .env.local.'
}

const main = async () => {
    const config = smtpConfig()
    const to = argTo() || process.env.MAIL_REDIRECT_TO?.trim() || config.auth.user
    console.log(`SMTP ${config.host}:${config.port} (${config.secure ? 'SSL' : 'STARTTLS'}) como ${config.auth.user}`)
    console.log(`Remetente: ${config.from.name} <${config.from.address}>${config.replyTo ? ` · responder para ${config.replyTo}` : ''}`)

    const transport = createSmtpTransport(config)
    await transport.verify()
    console.log('Conexão e login OK.')

    const content = renderEmail({
        subject: 'Teste de envio do Tio de Pet',
        preheader: 'Se você recebeu este e-mail, o SMTP está configurado.',
        greetingName: null,
        blocks: [
            { type: 'paragraph', text: 'Este é um e-mail de teste do Tio de Pet.' },
            { type: 'paragraph', text: 'Se ele chegou na caixa de entrada (e não no spam), o SMTP e o DNS do domínio estão certos.' },
            { type: 'field', label: 'Servidor', value: `${config.host}:${config.port}` },
            { type: 'action', label: 'Abrir o Tio de Pet', url: process.env.CLIENT_URL?.trim() || 'http://localhost:8081' },
            { type: 'note', text: `Enviado em ${new Date().toLocaleString('pt-BR')}.` },
        ],
    })
    const info = await transport.sendMail(buildMailMessage(config, to, content))
    console.log(`Enviado para ${to}. Aceitos: ${info.accepted.length}, recusados: ${info.rejected.length}. Message-ID: ${info.messageId}`)
    transport.close()
}

main().catch((error: { code?: string, responseCode?: number, command?: string, message?: string, statusCode?: number }) => {
    if (error.statusCode) {
        console.error(`Configuração: ${error.message}`)
    } else {
        console.error(`Falha no SMTP: code=${error.code ?? 'unknown'} responseCode=${error.responseCode ?? '-'} command=${error.command ?? '-'}`)
        console.error(hint(error.code, error.responseCode))
    }
    process.exitCode = 1
})
