// Profissional e catálogo próprios de um arquivo de teste.
// Os testes de integração rodam no mygroomer_dev, onde groomer@email.com e o catálogo de
// demonstração mudam pelo uso do app (endereço, preços, categorias). Quem depende de valores
// exatos cria aqui um profissional aprovado, com categoria, serviços, tipo profissional,
// disponibilidade e uma avaliação próprios, e apaga tudo no after.
const crypto = require('node:crypto')
const bcrypt = require('bcrypt')

const PASSWORD = 'admin'

// Base na Avenida Paulista, raio de 8 km: o geocoder local resolve "Avenida Paulista, São Paulo"
// dentro do raio e "Jabaquara, São Paulo" fora dele.
const BASE = {
    address: 'Avenida Paulista, São Paulo',
    latitude: -23.561414,
    longitude: -46.655881,
    radius_km: 8,
    postal_code: '01310100',
}

const OFFERS = [
    { key: 'banho', label: 'Banho', description: 'Banho de teste', price: 80, durations: [40, 60, 90] },
    { key: 'tosa', label: 'Tosa', description: 'Tosa de teste', price: 100, durations: [50, 70, 100] },
    { key: 'combo', label: 'Banho e tosa', description: 'Banho e tosa de teste', price: 150, durations: [80, 110, 140] },
]

const createIsolatedProvider = async (pool, { label = 'Teste' } = {}) => {
    const tag = crypto.randomUUID().slice(0, 8)
    const fixture = {
        tag,
        password: PASSWORD,
        base: BASE,
        userId: crypto.randomUUID(),
        providerId: crypto.randomUUID(),
        customerId: crypto.randomUUID(),
        categoryId: crypto.randomUUID(),
        typeId: crypto.randomUUID(),
        reviewBookingId: crypto.randomUUID(),
        name: `Groomer ${label} ${tag}`,
        email: `provider-${tag}@mygroomer.test`,
        customerEmail: `customer-${tag}@mygroomer.test`,
        categoryName: `Banho e Tosa ${tag}`,
        typeName: `Groomer ${tag}`,
        services: {},
        offers: {},
    }
    for (const offer of OFFERS) {
        fixture.services[offer.key] = { id: crypto.randomUUID(), name: `${offer.label} ${tag}`, price: offer.price }
        fixture.offers[offer.key] = crypto.randomUUID()
    }

    const hash = await bcrypt.hash(PASSWORD, 10)
    await pool.query(
        `INSERT INTO users(id, name, email, password, role, email_verified_at, address, phone_number) VALUES
         ($1, $2, $3, $5, 'provider', NOW(), 'Endereco ficticio - teste local', '+5511999990101'),
         ($4, 'Tutor isolado', $6, $5, 'customer', NOW(), 'Endereco ficticio - teste local', '+5511999990102')`,
        [fixture.userId, fixture.name, fixture.email, fixture.customerId, hash, fixture.customerEmail],
    )
    await pool.query(
        `INSERT INTO providers(
            id, user_id, is_verified, payout_method, total_jobs_completed, service_area,
            base_address, base_latitude, base_longitude, radius_km, base_postal_code, travel_fee_mode, attendance_rules
         ) VALUES ($1, $2, true, 'mobile_money', 1, 'Teste isolado', $3, $4, $5, $6, $7, 'included',
            'Atendimento em domicílio. O tutor precisa estar presente durante o serviço.')`,
        [fixture.providerId, fixture.userId, BASE.address, BASE.latitude, BASE.longitude, BASE.radius_km, BASE.postal_code],
    )
    await pool.query(
        `INSERT INTO provider_weekdays(provider_id, weekday, start_minute, end_minute) VALUES ($1, 0, 540, 1080)`,
        [fixture.providerId],
    )
    await pool.query(`INSERT INTO professional_types(id, name, is_active) VALUES ($1, $2, true)`, [fixture.typeId, fixture.typeName])
    await pool.query(
        `INSERT INTO provider_professional_types(provider_id, professional_type_id) VALUES ($1, $2)`,
        [fixture.providerId, fixture.typeId],
    )
    await pool.query(
        `INSERT INTO categories(id, name, description, is_active) VALUES ($1, $2, 'Categoria de teste isolado', true)`,
        [fixture.categoryId, fixture.categoryName],
    )
    for (const offer of OFFERS) {
        const service = fixture.services[offer.key]
        const [small, medium, large] = offer.durations
        await pool.query(
            `INSERT INTO services(id, name, description, category_id, is_active) VALUES ($1, $2, $3, $4, true)`,
            [service.id, service.name, offer.description, fixture.categoryId],
        )
        await pool.query(
            `INSERT INTO provider_services(
                id, provider_id, service_id, price, is_active, description, professional_type_id,
                price_small, price_medium, price_large, duration_small_minutes, duration_medium_minutes, duration_large_minutes
             ) VALUES ($1, $2, $3, $4, true, $5, $6, $4, $4, $4, $7, $8, $9)`,
            [fixture.offers[offer.key], fixture.providerId, service.id, offer.price, offer.description, fixture.typeId, small, medium, large],
        )
    }
    // Uma avaliação 5 sobre um atendimento concluído: média 5, contagem 1.
    await pool.query(
        `INSERT INTO bookings(id, customer_id, provider_service_id, scheduled_at, booking_status, customer_location, completed_at)
         VALUES ($1, $2, $3, NOW() - INTERVAL '3 days', 'completed', 'Endereco ficticio para teste', NOW() - INTERVAL '3 days')`,
        [fixture.reviewBookingId, fixture.customerId, fixture.offers.banho],
    )
    await pool.query(
        `INSERT INTO reviews(id, customer_id, provider_user_id, booking_id, rating, comment)
         VALUES ($1, $2, $3, $4, 5, 'Avaliação de teste isolado.')`,
        [crypto.randomUUID(), fixture.customerId, fixture.userId, fixture.reviewBookingId],
    )

    fixture.cleanup = async () => {
        const offerIds = Object.values(fixture.offers)
        const serviceIds = Object.values(fixture.services).map(service => service.id)
        const userIds = [fixture.userId, fixture.customerId]
        await pool.query('DELETE FROM reviews WHERE provider_user_id = $1 OR customer_id = ANY($2::uuid[])', [fixture.userId, userIds])
        await pool.query(
            `DELETE FROM bookings WHERE provider_service_id IN (SELECT id FROM provider_services WHERE provider_id = $1)
             OR provider_service_id = ANY($2::uuid[]) OR customer_id = ANY($3::uuid[])`,
            [fixture.providerId, offerIds, userIds],
        )
        await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
        await pool.query('DELETE FROM provider_services WHERE service_id = ANY($1::uuid[]) OR category_id = $2', [serviceIds, fixture.categoryId])
        await pool.query('DELETE FROM services WHERE id = ANY($1::uuid[]) OR category_id = $2', [serviceIds, fixture.categoryId])
        await pool.query('DELETE FROM categories WHERE id = $1', [fixture.categoryId])
        await pool.query('UPDATE provider_services SET professional_type_id = NULL WHERE professional_type_id = $1', [fixture.typeId])
        await pool.query('DELETE FROM provider_professional_types WHERE professional_type_id = $1', [fixture.typeId])
        await pool.query('DELETE FROM professional_types WHERE id = $1', [fixture.typeId])
    }
    return fixture
}

module.exports = { createIsolatedProvider, ISOLATED_PROVIDER_PASSWORD: PASSWORD, ISOLATED_PROVIDER_BASE: BASE }
