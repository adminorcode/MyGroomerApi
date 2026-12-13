import bcrypt from 'bcrypt'
import { RegisterInput, Role } from './user.types'
import { generateVerificationToken } from './token'
import { createUser, findUserByEmail, findUserByForgotPasswordToken, findUserByVerificationToken, resetPassword, storeForgotPasswordToken, updateUser, verifyUserEmail } from './user.service'
import { AppError } from '../../shared/errors'
import { generateJwtToken } from '../../shared/auth/jwt'
import crypto from 'crypto'
import { sendEmailVerificationToken, sendPasswordResetEmail } from '../../integrations/email/email'
import { insertProvider } from '../provider/provider.service'
import { isLocalTestMode } from '../../config/runtime.config'
import { withTransaction } from '../../shared/db/transaction'
import { PoolClient } from 'pg'
import { writeRegistration } from '../provider/registration.service'
import { SUSPENDED_LOGIN_MESSAGE } from './account-status'


export const registerUser = async (user:RegisterInput)=>{
    
    try {
        // check if email exists
        const existingEmail = await findUserByEmail(user.email)
        if (existingEmail){
            throw new AppError('Este e-mail já está em uso.', 409)
        }
        // hash password
        const salt = await bcrypt.genSalt(10)
        const hashed_password = await bcrypt.hash(user.password, salt)

        // generate email verification token
        const email_token = generateVerificationToken()

        const createdUser = await withTransaction(async (client) => {
            const created = await createUser({
                ...user,
                role: user.role ?? Role.CUSTOMER,
                password: hashed_password,
                email_verification_token: isLocalTestMode() ? undefined : email_token.token,
                email_verification_token_expires_at: isLocalTestMode() ? undefined : email_token.expiry,
                email_verified_at: isLocalTestMode() ? new Date() : undefined,
                terms_accepted_at: user.accepted_terms === true ? new Date() : undefined,
            }, client)

            if (user.role === Role.PROVIDER) {
                const provider = await insertProvider({
                    user_id: created.id,
                    payout_method: user.payout_method,
                    momo_number: user.momo_number,
                    momo_provider: user.momo_provider,
                    bank_account_number: user.bank_account_number,
                    bank_account_name: user.bank_account_name,
                    bank_code: user.bank_code,
                    id_document_url: user.id_document_url,
                    service_area: user.service_area,
                }, client)
                if (!provider) throw new AppError('Não foi possível concluir o cadastro de groomer', 500)
                if (user.registration) {
                    await writeRegistration(client, provider.id, {
                        name: created.name, email: created.email, phone_number: created.phone_number ?? '',
                        ...user.registration, mode: 'continue',
                    })
                }
            }

            return created
        })

        // send verification email
        await sendEmailVerificationToken(email_token.token, user.email)

        return {success:true, message:'Conta criada com sucesso', email: user.email, requires_verification: !isLocalTestMode()}
    } catch (error) {
        throw error
    }
}

export const verifyEmail = async (token:string) => {

    try {
        const user = await findUserByVerificationToken(token)
    
        if (!user){
            throw new AppError('Usuário não encontrado.', 404)
        }

        // check if token has expired
        if (!user.email_verification_token_expires_at) {
            throw new AppError('Token de verificação inválido.', 400)
        }

        const is_token_expired = user.email_verification_token_expires_at < new Date()

        if(is_token_expired){
            throw new AppError('O token de verificação expirou.', 400)
        }
    
        await verifyUserEmail(user.id)

        return {success:true, message:'E-mail verificado com sucesso'}
        
    } catch (error) {
        throw error
    }
}

export const loginUser = async (email:string, user_password:string) => {
    try {
        const existingUser = await findUserByEmail(email)

        if (!existingUser){
            throw new AppError('E-mail ou senha inválidos', 401)
        }

        if (!existingUser.email_verified_at){
            throw new AppError('Verifique seu e-mail antes de entrar.', 404)
        }

        if (existingUser.google_id && !existingUser.password) {
            throw new AppError('Use o Google para entrar', 400)
        }

        const passwordMatch = await bcrypt.compare(user_password, existingUser.password as string)

        if (!passwordMatch){
            throw new AppError('E-mail ou senha inválidos', 401)
        }

        // 065 (D05): conta suspensa não entra. Conferido depois da senha para não revelar a
        // situação da conta a quem não tem a credencial.
        if (existingUser.suspended_at){
            throw new AppError(SUSPENDED_LOGIN_MESSAGE, 403)
        }

        const payload={
            id: existingUser.id,
            role: existingUser.role,
            email: existingUser.email,
            name: existingUser.name
        }
        
        // sign token
        const token = generateJwtToken(payload)

        const {
            password, email_verification_token, forgot_password_token,
            suspended_at, suspension_reason, suspended_by, account_notice_status, account_notice_recorded_at,
            ...safeUser
        } = existingUser

        return {
            success: true,
            message: 'Login realizado com sucesso',
            user:safeUser,
            token
        }
        
    } catch (error) {
        throw error
    }

}

export const forgotPassword = async (email:string) => {
    try {
        const user = await findUserByEmail(email)

        if (!user){
            throw new AppError('Usuário não encontrado.', 404)
        }

        // generate forgot password token
        const passwordToken = generateVerificationToken()

        const hashToken = crypto.createHash('sha256').update(passwordToken.token).digest('hex')

        await storeForgotPasswordToken(email, hashToken, passwordToken.expiry)

        await sendPasswordResetEmail(user.email, passwordToken.token)

        return {
            success: true,
            message: 'E-mail de redefinição de senha enviado',
            ...(isLocalTestMode() ? { reset_token: passwordToken.token } : {})
        }
    } catch (error) {
        throw error
    }
}

export const resetUserPassword = async (token:string, password:string)=>{
    try {
        // hash password token 
        const hashed_token = crypto.createHash('sha256').update(token).digest('hex')
        const user = await findUserByForgotPasswordToken(hashed_token)

        if (!user || !user.forgot_password_token_expires_at){
            throw new AppError('Token inválido.', 401)
        } 

        // check if the token has expired
        const is_token_expired = user.forgot_password_token_expires_at < new Date()

        if (is_token_expired){
            throw new AppError('O token expirou.', 400)
        }

        // hash new password
        const salt = await bcrypt.genSalt(10)
        const hashed_password = await bcrypt.hash(password, salt)

        await resetPassword(user.id, hashed_password)

        return { 
            success: true,
            message: 'Senha redefinida com sucesso'
        }

    } catch (error) {
        throw error
    }
}

export const assignProviderRole = (userId: string, client?: PoolClient) => (
    updateUser(userId, { role: Role.PROVIDER }, client)
)

export { findUserById } from './user.service'
