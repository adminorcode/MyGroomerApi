// Plano 038: regra da área, normalização dos nomes e recusas do schema. Roda sobre o build em dist/.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { evaluateArea, placeKey, stateCode, STATE_CODES, UNKNOWN_PLACE } = require('../dist/modules/provider/service-area')
const { saveServiceLocationSchema, areaSuggestionsSchema } = require('../dist/modules/provider/provider.schemas')

const rule = (kind, mode, name, city = 'Porto Alegre', state = 'RS') =>
    ({ kind, mode, name_key: placeKey(name), city_key: placeKey(city), state })
const settings = (areas = [], radius_enabled = true, radius_km = 5) => ({ areas, radius_enabled, radius_km })
const at = (...districts) => ({ districts, city: 'Porto Alegre', state: 'RS' })

test('names compare without accents, case or punctuation', () => {
    assert.equal(placeKey('  Mont\'Serrat '), placeKey('mont serrat'))
    assert.equal(placeKey('SÃO JOÃO'), 'sao joao')
    assert.notEqual(placeKey('Jardim Itu'), placeKey('Jd. Itu'))
    assert.equal(STATE_CODES.length, 27)
    assert.equal(stateCode(undefined, 'BR-RS'), 'RS')
    assert.equal(stateCode(null, null, 'Rio Grande do Sul'), 'RS')
    assert.equal(stateCode('XX', 'Montevidéu'), null)
})

test('AC-04: radius, included city and included district each put the address inside', () => {
    assert.equal(evaluateArea(settings(), 5, UNKNOWN_PLACE), 'inside')
    assert.equal(evaluateArea(settings(), 5.01, UNKNOWN_PLACE), 'outside')
    assert.equal(evaluateArea(settings([rule('city', 'include', 'Porto Alegre')]), 40, at('Restinga')), 'inside')
    assert.equal(evaluateArea(settings([rule('district', 'include', 'Restinga')]), 40, at('RESTÍNGA')), 'inside')
    assert.equal(evaluateArea(settings([rule('district', 'include', 'Vila Castelo')]), 40, at('Restinga', 'Vila Castelo')), 'inside')
})

test('AC-04: the same name in another city or state does not match', () => {
    const areas = [rule('district', 'include', 'Centro', 'Canoas'), rule('city', 'include', 'Porto Alegre', 'Porto Alegre', 'SC')]
    assert.equal(evaluateArea(settings(areas), 40, at('Centro')), 'outside')
})

test('AC-05: an excluded district wins over radius, city and included district', () => {
    const areas = [rule('city', 'include', 'Porto Alegre'), rule('district', 'include', 'Vila Castelo'), rule('district', 'exclude', 'Restinga')]
    assert.equal(evaluateArea(settings(areas), 1, at('Restinga', 'Vila Castelo')), 'outside')
    assert.equal(evaluateArea(settings(areas), 1, at('Tristeza')), 'inside')
})

test('AC-07: a disabled radius does not count', () => {
    const areas = [rule('district', 'include', 'Restinga')]
    assert.equal(evaluateArea(settings(areas, false), 1, at('Centro')), 'outside')
    assert.equal(evaluateArea(settings(areas, false), 1, at('Restinga')), 'inside')
})

test('AC-08: an unidentified district only matters where the list depends on it', () => {
    const local = [rule('district', 'exclude', 'Restinga')]
    const elsewhere = [rule('district', 'exclude', 'Centro', 'Canoas')]
    assert.equal(evaluateArea(settings(local), 1, at()), 'unknown')
    assert.equal(evaluateArea(settings(elsewhere), 1, at()), 'inside')
    assert.equal(evaluateArea(settings(elsewhere), 1, UNKNOWN_PLACE), 'unknown')
    // Fora de qualquer forma: não há dúvida a mostrar.
    assert.equal(evaluateArea(settings(local), 40, at()), 'outside')
    assert.equal(evaluateArea(settings([rule('district', 'include', 'Restinga')]), 40, at()), 'unknown')
    assert.equal(evaluateArea(settings([rule('city', 'include', 'Porto Alegre')]), 40, at()), 'inside')
})

const body = (overrides = {}) => ({
    address: 'Avenida Paulista, São Paulo', postal_code: '01310-100', radius_km: 8, travel_fee_mode: 'included', ...overrides,
})
const item = (overrides = {}) => ({ kind: 'district', mode: 'include', name: 'Moema', city: 'São Paulo', state: 'SP', ...overrides })
const accepts = value => saveServiceLocationSchema.safeParse(value).success

test('AC-03: the schema refuses the same combinations as the screen', () => {
    assert.equal(accepts(body()), true)
    assert.equal(accepts(body({ radius_km: null })), false)
    assert.equal(accepts(body({ radius_enabled: false, radius_km: null })), false)
    assert.equal(accepts(body({ radius_enabled: false, areas: [] })), false)
    assert.equal(accepts(body({ radius_enabled: false, areas: [item({ mode: 'exclude' })] })), false)
    assert.equal(accepts(body({ radius_enabled: false, radius_km: null, areas: [item()] })), true)
    const point = { latitude: -23.56, longitude: -46.65 }
    for (const postal_code of [undefined, null, '', '0131010']) assert.equal(accepts(body({ ...point, postal_code })), false, String(postal_code))
    // App anterior ao plano: sem a chave e sem a lista. A lista sem a chave seria ambígua.
    assert.equal(accepts(body({ areas: [item()] })), false)
})

test('AC-01: the schema refuses invalid items', () => {
    const refused = [
        item({ state: 'XX' }), item({ state: 'sp' }), item({ name: '  ' }), item({ name: '--' }), item({ city: '' }),
        item({ name: 'a'.repeat(101) }), item({ kind: 'state' }), item({ mode: 'maybe' }), item({ extra: 1 }),
        item({ kind: 'city', name: 'São Paulo', mode: 'exclude' }), item({ kind: 'city', name: 'Moema' }),
    ]
    for (const area of refused) assert.equal(accepts(body({ radius_enabled: true, areas: [area] })), false, JSON.stringify(area))
    assert.equal(accepts(body({ radius_enabled: true, areas: [item(), item({ mode: 'exclude', name: 'MOEMA', city: 'Sao Paulo' })] })), false)
    assert.equal(accepts(body({ radius_enabled: true, areas: [item(), item()] })), true)
    assert.equal(accepts(body({ radius_enabled: true, areas: [item({ kind: 'city', name: 'Sao Paulo' })] })), true)
    assert.equal(areaSuggestionsSchema.safeParse({ q: 'ab' }).success, false)
})

test('AC-01: suggestions skip villages and incomplete places and name the district', async () => {
    const { suggestAreas } = require('../dist/modules/provider/base-geocoder')
    const realFetch = global.fetch
    const realKey = process.env.GEOAPIFY_API_KEY
    process.env.GEOAPIFY_API_KEY = 'test'
    const point = { lat: -30, lon: -51, iso3166_2: 'BR-RS' }
    let asked
    global.fetch = async url => {
        asked = new URL(url)
        return Response.json({ results: [
            { ...point, result_type: 'city', name: 'Porto Alegre', city: 'Porto Alegre' },
            { ...point, result_type: 'city', name: 'Povoado', city: 'Viamão' },
            { ...point, result_type: 'suburb', name: 'Bom Fim', suburb: 'Bom Fim', city: 'Porto Alegre' },
            { ...point, result_type: 'suburb', name: 'BOM FIM', suburb: 'BOM FIM', city: 'Porto Alegre' },
            { ...point, result_type: 'suburb', name: 'Vila', suburb: 'Restinga', quarter: 'Vila', city: 'Porto Alegre' },
            { ...point, result_type: 'suburb', name: 'Sem cidade', suburb: 'Sem cidade' },
            { lat: -30, lon: -51, result_type: 'suburb', name: 'Sem UF', suburb: 'Sem UF', city: 'Porto Alegre' },
            { ...point, result_type: 'street', name: 'Rua', suburb: 'Centro', city: 'Porto Alegre' },
        ] })
    }
    try {
        const found = await suggestAreas('porto', { latitude: -30, longitude: -51 })
        assert.deepEqual(found.map(place => `${place.kind}:${place.name}/${place.city}/${place.state}`),
            ['city:Porto Alegre/Porto Alegre/RS', 'district:Bom Fim/Porto Alegre/RS', 'district:Vila/Porto Alegre/RS'])
        assert.equal(asked.searchParams.get('bias'), 'proximity:-51,-30')
    } finally {
        global.fetch = realFetch
        if (realKey === undefined) delete process.env.GEOAPIFY_API_KEY
        else process.env.GEOAPIFY_API_KEY = realKey
    }
})
