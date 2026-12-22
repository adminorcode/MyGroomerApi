import { execute, sql } from '../shared/db/drizzle'
import { hash } from 'bcrypt'
import { users } from '../modules/auth/user.table'
import { bookings } from '../modules/booking/booking.table'
import { categories, services } from '../modules/catalog/catalog.table'
import { conversations, messages } from '../modules/conversation/conversation.table'
import { professionalTypes, providerProfessionalTypes } from '../modules/professional-type/professional-type.table'
import { providerServices, providerWeekdays, providers } from '../modules/provider/provider.table'
import { crc32, deflateSync } from 'zlib'
import { petCareItems, pets } from '../modules/pet/pet.table'
import { reviews } from '../modules/review/review.table'
import { transactions } from '../modules/payout/transaction.table'
import { assertLocalTestDatabase } from '../config/runtime.config'
import { withDatabaseTransaction } from './database'
// 062: profissional com pedido de validação pendente, foto do documento e galeria.
import {
    providerGalleryPhotos,
    providerRegistrationAttachments,
    providerRegistrations,
    providerVerificationRequests,
} from '../modules/provider/provider.table'

/** 062: PNG RGB fictício (faixas), para a foto do documento e da galeria de demonstração. */
const demoPng = (width: number, height: number, paint: (x: number, y: number) => [number, number, number]) => {
    const chunk = (type: string, data: Buffer) => {
        const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
        const length = Buffer.alloc(4); length.writeUInt32BE(data.length)
        const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0)
        return Buffer.concat([length, body, crc])
    }
    const header = Buffer.alloc(13)
    header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2
    const rows: Buffer[] = []
    for (let y = 0; y < height; y += 1) {
        const row = Buffer.alloc(1 + width * 3)
        for (let x = 0; x < width; x += 1) row.set(paint(x, y), 1 + x * 3)
        rows.push(row)
    }
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
}

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const tinyGif = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

/**
 * Pet de demonstração com cuidados no formato da migração 025: vacinação sem resposta e os textos
 * antigos convertidos em itens (o `other` junta comportamento, condições e observações, rotulados).
 * Serve ao caso de edição de pet migrado (plano 054, AC-08). Os itens só entram quando o pet é criado.
 */
const migratedPetCare = [
    ['allergy', 'Frango'],
    ['medication', 'Apoquel, 1 comprimido pela manhã'],
    ['other', 'Comportamento: Fica arisco no começo\nCondições de saúde: Otite recorrente\nObservações: Tosa na tesoura'],
] as const
export const seedLocal = async () => {
    assertLocalTestDatabase()
    const password = await hash('admin', 10)
    await withDatabaseTransaction(async client => {
        await execute(client, sql`SELECT pg_advisory_xact_lock(hashtext('mygroomer:local-seed'))`)
        for (const [number, name, email, role] of [
            [1, 'Tutor de Teste', 'tutor@email.com', 'customer'],
            [2, 'Groomer de Teste', 'groomer@email.com', 'provider']
        ] as const) {
            await execute(client, sql`
                INSERT INTO ${users}(id,name,email,password,role,email_verified_at,address,phone_number)
                VALUES (${id(number)},${name},${email},${password},${role},NOW(),'Endereco ficticio - teste local','+5511999999999')
                ON CONFLICT (id) DO UPDATE SET
                    name = EXCLUDED.name,
                    email = EXCLUDED.email,
                    password = EXCLUDED.password,
                    role = EXCLUDED.role
            `)
        }
        // Equipe de demonstração (plano 058): decide os pedidos de validação pelas rotas /admin.
        // Não sobrescreve um admin@email.com que já exista com outro id.
        await execute(client, sql`
            INSERT INTO ${users}(id,name,email,password,role,email_verified_at)
            VALUES (${id(70)},'Equipe de Teste','admin@email.com',${password},'admin',NOW())
            ON CONFLICT DO NOTHING
        `)
        await execute(client, sql`
            INSERT INTO ${providers}(id,user_id,is_verified,payout_method,momo_number,momo_provider,total_jobs_completed,service_area)
            VALUES (${id(3)},${id(2)},true,'mobile_money','000000000','mtn',3,'Demonstracao local')
            ON CONFLICT DO NOTHING
        `)
        // 076: só profissional aprovado aparece na busca e recebe pedidos. O groomer de demonstração
        // (groomer@email.com) fica sempre aprovado, inclusive em bancos semeados antes desta regra.
        await execute(client, sql`
            UPDATE ${providers} SET
            is_verified = true,
            base_address = COALESCE(${providers.base_address}, 'Avenida Paulista, São Paulo'),
            base_latitude = COALESCE(${providers.base_latitude}, -23.561414),
            base_longitude = COALESCE(${providers.base_longitude}, -46.655881),
            radius_km = COALESCE(${providers.radius_km}, 8),
            base_postal_code = COALESCE(${providers.base_postal_code}, '01310100'),
            travel_fee_mode = COALESCE(${providers.travel_fee_mode}, 'included'),
            attendance_rules = COALESCE(NULLIF(btrim(${providers.attendance_rules}), ''), 'Atendimento em domicílio. O tutor precisa estar presente durante o serviço.')
            WHERE ${providers.id} = ${id(3)}
        `)
        // Lugar público da base (plano 038), só enquanto o ponto ainda é o de demonstração.
        await execute(client, sql`
            UPDATE ${providers} SET base_district = 'Cerqueira César', base_city = 'São Paulo', base_state = 'SP'
            WHERE ${providers.id} = ${id(3)} AND ${providers.base_city} IS NULL
                AND ${providers.base_latitude} = -23.561414 AND ${providers.base_longitude} = -46.655881
        `)
        await execute(client, sql`
            INSERT INTO ${providerWeekdays}(provider_id, weekday, start_minute, end_minute)
            VALUES (${id(3)}, 0, 540, 1080)
            ON CONFLICT DO NOTHING
        `)
        await execute(client, sql`
            INSERT INTO ${professionalTypes}(id, name, is_active)
            VALUES (${id(50)}, 'Groomer', true)
            ON CONFLICT (id) DO NOTHING
        `)
        await execute(client, sql`
            INSERT INTO ${providerProfessionalTypes}(provider_id, professional_type_id)
            VALUES (${id(3)}, ${id(50)})
            ON CONFLICT DO NOTHING
        `)
        await execute(client, sql`
            INSERT INTO ${categories}(id,name,description,is_active) VALUES
            (${id(4)},'Banho e Tosa','Servicos demonstrativos para explorar o aplicativo',true) ON CONFLICT DO NOTHING
        `)
        const catalog = [[5,'Banho','Banho demonstrativo',80],[6,'Tosa','Tosa demonstrativa',100],[7,'Banho e tosa','Atendimento demonstrativo completo',150]] as const
        for (const [number,name,description,price] of catalog) {
            await execute(client, sql`
                INSERT INTO ${services}(id,name,description,category_id,is_active)
                VALUES (${id(number)},${name},${description},${id(4)},true) ON CONFLICT DO NOTHING
            `)
            await execute(client, sql`
                INSERT INTO ${providerServices}(id,provider_id,service_id,price)
                VALUES (${id(number+5)},${id(3)},${id(number)},${price}) ON CONFLICT DO NOTHING
            `)
        }
        const sized = [
            [10, 'Banho demonstrativo', 40, 60, 90],
            [11, 'Tosa demonstrativa', 50, 70, 100],
            [12, 'Atendimento demonstrativo completo', 80, 110, 140],
        ] as const
        for (const [number, description, small, medium, large] of sized) {
            await execute(client, sql`
                UPDATE ${providerServices} SET
                description = COALESCE(NULLIF(btrim(${providerServices.description}), ''), ${description}),
                professional_type_id = COALESCE(${providerServices.professional_type_id}, ${id(50)}),
                price_small = COALESCE(${providerServices.price_small}, ${providerServices.price}),
                price_medium = COALESCE(${providerServices.price_medium}, ${providerServices.price}),
                price_large = COALESCE(${providerServices.price_large}, ${providerServices.price}),
                duration_small_minutes = COALESCE(${providerServices.duration_small_minutes}, ${small}),
                duration_medium_minutes = COALESCE(${providerServices.duration_medium_minutes}, ${medium}),
                duration_large_minutes = COALESCE(${providerServices.duration_large_minutes}, ${large})
                WHERE ${providerServices.id} = ${id(number)}
            `)
        }
        for (const [number,status,days] of [[20,'pending_confirmation',1],[21,'confirmed',2],[22,'in_progress',0],[23,'completed',-2],[24,'cancelled',-1]] as const) {
            await execute(client, sql`
                INSERT INTO ${bookings}(id,customer_id,provider_service_id,scheduled_at,booking_status,customer_location,completed_at)
                VALUES (
                    ${id(number)},${id(1)},${id(10)},NOW()+${days}*INTERVAL '1 day',${status}::public.booking_status_type,
                    'Endereco ficticio para teste',
                    CASE WHEN ${status}::public.booking_status_type='completed' THEN NOW()-INTERVAL '2 days' ELSE NULL END
                )
                ON CONFLICT DO NOTHING
            `)
        }
        await execute(client, sql`
            INSERT INTO ${conversations}(id,booking_id,customer_id,provider_id)
            VALUES (${id(30)},${id(21)},${id(1)},${id(2)}) ON CONFLICT DO NOTHING
        `)
        for (const [number,sender,content] of [[31,2,'Ola! Esta conversa usa dados de demonstracao.'],[32,1,'Perfeito, estou testando o aplicativo.']] as const) {
            await execute(client, sql`
                INSERT INTO ${messages}(id,conversation_id,sender_id,content,is_seen)
                VALUES (${id(number)},${id(30)},${id(sender)},${content},false) ON CONFLICT DO NOTHING
            `)
        }
        await execute(client, sql`
            INSERT INTO ${reviews}(id,customer_id,provider_user_id,booking_id,rating,comment)
            VALUES (${id(40)},${id(1)},${id(2)},${id(23)},5,'Avaliacao ficticia para demonstracao local.')
            ON CONFLICT DO NOTHING
        `)
        await execute(client, sql`
            INSERT INTO ${transactions}(id,booking_id,customer_user_id,provider_user_id,amount,transaction_type,transaction_status)
            VALUES (${id(41)},${id(23)},${id(1)},${id(2)},72,'payout','completed') ON CONFLICT DO NOTHING
        `)
        const insertedPet = await execute<{ id: string }>(client, sql`
            INSERT INTO ${pets}(id, owner_id, name, species, breed, size, age_years, weight_kg, photo_url)
            VALUES (${id(60)}, ${id(1)}, 'Josefino', 'dog', 'SRD', 'small', 4, 8.5, ${tinyGif})
            ON CONFLICT (id) DO NOTHING
            RETURNING ${pets.id}
        `)
        if (insertedPet.rowCount) {
            for (const [kind, detail] of migratedPetCare) {
                await execute(client, sql`
                    INSERT INTO ${petCareItems}(pet_id, kind, detail)
                    VALUES (${id(60)}, ${kind}, ${detail})
                    ON CONFLICT (pet_id, kind) DO NOTHING
                `)
            }
        }
        // 062 (épico 060): profissional de demonstração com pedido de validação em análise, foto do
        // documento (PNG 1x1 fictício) e duas fotos na galeria, para a fila "Cadastros" do admin.
        // Ids no bloco 62xx. Nada é sobrescrito; o pedido só entra se não houver outro pendente.
        const identityPhoto = demoPng(320, 200, (x, y) => (y < 40 ? [46, 125, 110] : x > 20 && x < 100 && y > 60 && y < 170 ? [200, 200, 200] : y % 24 < 4 && x > 120 ? [90, 90, 90] : [236, 240, 232]))
        const workPhoto = (seed: number) => demoPng(160, 160, (x, y) => [(x * 3 + seed * 60) % 255, (y * 2 + 80) % 255, 150])
        await execute(client, sql`
            INSERT INTO ${users}(id,name,email,password,role,email_verified_at,phone_number)
            VALUES (${id(6201)},'Profissional em Análise','analise@email.com',${password},'provider',NOW(),'+5551988887777')
            ON CONFLICT DO NOTHING
        `)
        const pendingProvider = await execute(client, sql`
            INSERT INTO ${providers}(id,user_id,is_verified,service_area)
            SELECT ${id(6202)},${id(6201)},false,'Demonstracao local'
            WHERE EXISTS (SELECT 1 FROM ${users} WHERE ${users.id} = ${id(6201)})
            ON CONFLICT DO NOTHING
            RETURNING ${providers.id}
        `)
        if (pendingProvider.rowCount) {
            await execute(client, sql`
                INSERT INTO ${providerProfessionalTypes}(provider_id, professional_type_id)
                VALUES (${id(6202)}, ${id(50)}) ON CONFLICT DO NOTHING
            `)
            await execute(client, sql`
                INSERT INTO ${providerRegistrations}(provider_id,name,email,phone_number,document,experience,certifications,professional_type_ids,status)
                VALUES (${id(6202)},'Profissional em Análise','analise@email.com','+5551988887777','52998224725',
                    'Atendo banho e tosa em domicílio há quatro anos em Porto Alegre.','',ARRAY[${id(50)}]::uuid[],'completed')
                ON CONFLICT DO NOTHING
            `)
            await execute(client, sql`
                INSERT INTO ${providerRegistrationAttachments}(id,provider_id,name,mime_type,size,content,kind)
                VALUES (${id(6204)},${id(6202)},'rg-frente.png','image/png',${identityPhoto.length},${identityPhoto},'identity_document')
                ON CONFLICT DO NOTHING
            `)
            for (const photo of [6205, 6206]) {
                const content = workPhoto(photo)
                await execute(client, sql`
                    INSERT INTO ${providerGalleryPhotos}(id,provider_id,mime_type,size,content)
                    VALUES (${id(photo)},${id(6202)},'image/png',${content.length},${content})
                    ON CONFLICT DO NOTHING
                `)
            }
            await execute(client, sql`
                INSERT INTO ${providerVerificationRequests}(id,provider_id,status,submitted_by,submitted_at)
                VALUES (${id(6203)},${id(6202)},'pending',${id(6201)},NOW() - INTERVAL '2 days')
                ON CONFLICT DO NOTHING
            `)
        }
        console.log('Local demonstration data ready; existing records preserved. No payment was created or sent.')
    })
}

const entry = process.argv[1]?.replace(/\\/g, '/')
if (entry && /seed-local\.(ts|js|mjs|cjs)$/.test(entry)) {
    seedLocal().catch(error => { console.error(`Local seed failed: ${error.message}`); process.exitCode = 1 })
}
