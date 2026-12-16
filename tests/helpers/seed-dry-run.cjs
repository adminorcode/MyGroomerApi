// Executa o seed local duas vezes dentro de UMA transação e desfaz tudo no fim (ROLLBACK).
// O mygroomer_dev guarda dados que o usuário mudou pelo app (groomer@email.com, catálogo de
// demonstração); o seed real os tocaria (por exemplo, devolve o tipo Groomer a uma oferta sem tipo).
// Aqui nada é gravado: o teste lê, na mesma transação, retratos antes, depois da 1ª e da 2ª execução.
// Uso: node tests/helpers/seed-dry-run.cjs <categoryId>  -> última linha do stdout: SEED_DRY_RUN <json>
require('dotenv').config({ quiet: true })
require('ts-node').register({ transpileOnly: true })
const path = require('node:path')
const { Pool } = require('pg')

const src = path.join(__dirname, '..', '..', 'src', 'scripts')
const database = require(path.join(src, 'database.ts'))
const { seedLocal } = require(path.join(src, 'seed-local.ts'))

const watchedCategoryIds = process.argv.slice(2)

const snapshot = async client => {
    const counts = (await client.query(`
        SELECT
            (SELECT count(*) FROM users)::int AS users,
            (SELECT count(*) FROM users WHERE role = 'admin')::int AS admins,
            (SELECT count(*) FROM providers)::int AS providers,
            (SELECT count(*) FROM provider_services)::int AS provider_services,
            (SELECT count(*) FROM provider_professional_types)::int AS provider_professional_types,
            (SELECT count(*) FROM provider_weekdays)::int AS provider_weekdays,
            (SELECT count(*) FROM professional_types)::int AS professional_types,
            (SELECT count(*) FROM categories)::int AS categories,
            (SELECT count(*) FROM services)::int AS services,
            (SELECT count(*) FROM bookings)::int AS bookings,
            (SELECT count(*) FROM reviews)::int AS reviews,
            (SELECT count(*) FROM pets)::int AS pets
    `)).rows[0]
    const categories = (await client.query(
        'SELECT id, name, description, is_active FROM categories WHERE id = ANY($1::uuid[]) ORDER BY id',
        [watchedCategoryIds],
    )).rows
    const duplicatedNames = (await client.query(`
        SELECT 'categories' AS kind, lower(btrim(name)) AS name FROM categories GROUP BY 2 HAVING count(*) > 1
        UNION ALL SELECT 'services', lower(btrim(name)) FROM services GROUP BY 2 HAVING count(*) > 1
        UNION ALL SELECT 'professional_types', lower(btrim(name)) FROM professional_types GROUP BY 2 HAVING count(*) > 1
        UNION ALL SELECT 'users', lower(email) FROM users GROUP BY 2 HAVING count(*) > 1
    `)).rows
    return { counts, categories, duplicatedNames }
}

database.withDatabaseTransaction = async operation => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL })
    const client = await pool.connect()
    const result = {}
    try {
        // REPEATABLE READ: os retratos não enxergam o que outros testes gravam em paralelo no mesmo banco.
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
        result.before = await snapshot(client)
        await operation(client)
        result.first = await snapshot(client)
        await operation(client)
        result.second = await snapshot(client)
    } finally {
        await client.query('ROLLBACK')
        client.release()
        await pool.end()
    }
    console.log(`SEED_DRY_RUN ${JSON.stringify(result)}`)
}

seedLocal().catch(error => {
    console.error(`Seed dry run failed: ${error.message}`)
    process.exitCode = 1
})
