// Plano 059: conta da taxa de deslocamento (AC-03, AC-04). Roda sobre o build em dist/.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { quoteTravelFee, publicTravelFee, totalPrice, roundTripKm, perKmAmount } = require('../dist/modules/provider/travel-fee')

const base = { latitude: -30.0346, longitude: -51.2177 }
// Ponto a uma distância em linha reta conhecida, ao norte da base.
const north = km => ({ latitude: base.latitude + km / 111.195, longitude: base.longitude })
const settings = (overrides = {}) => ({
    travel_fee_mode: null, travel_fee_fixed: null, travel_fee_per_km: null,
    base_latitude: String(base.latitude), base_longitude: String(base.longitude),
    ...overrides,
})

test('sem taxa vale zero e o total é o serviço', () => {
    const quote = quoteTravelFee(settings({ travel_fee_mode: 'included' }), north(3))
    assert.deepEqual(quote, { mode: 'included', amount: 0, per_km: null, round_trip_km: null })
    assert.equal(totalPrice(80, quote), 80)
})

test('valor fixo não depende da distância', () => {
    const quote = quoteTravelFee(settings({ travel_fee_mode: 'fixed', travel_fee_fixed: '15.00' }), null)
    assert.deepEqual(quote, { mode: 'fixed', amount: 15, per_km: null, round_trip_km: null })
    assert.equal(totalPrice(80.1, quote), 95.1)
})

test('por km cobra ida e volta com 0,1 km e centavos', () => {
    // 3,7 km em linha reta × 1,4 × 2 = 10,36 → 10,4 km → 10,4 × R$ 2,00 = R$ 20,80.
    const quote = quoteTravelFee(settings({ travel_fee_mode: 'per_km', travel_fee_per_km: '2.00' }), north(3.7))
    assert.equal(quote.mode, 'per_km')
    assert.equal(quote.round_trip_km, 10.4)
    assert.equal(quote.per_km, 2)
    assert.equal(quote.amount, 20.8)
    assert.equal(totalPrice(80, quote), 100.8)
})

test('a conta do por km fecha em centavos sem resíduo de float', () => {
    assert.equal(perKmAmount(10.4, 2), 20.8)
    assert.equal(perKmAmount(3.3, 1.15), 3.8) // 3,795 → 3,80
    assert.equal(perKmAmount(0.1, 0.1), 0.01)
    assert.equal(perKmAmount(7.7, 3.33), 25.64) // 25,641
    assert.equal(roundTripKm(base, base), 0)
})

test('por km sem coordenadas do tutor ou sem base não inventa valor', () => {
    const fee = { travel_fee_mode: 'per_km', travel_fee_per_km: 2 }
    const noCustomer = quoteTravelFee(settings(fee), null)
    assert.deepEqual(noCustomer, { mode: 'per_km', amount: null, per_km: 2, round_trip_km: null })
    assert.equal(totalPrice(80, noCustomer), null)
    const noBase = quoteTravelFee(settings({ ...fee, base_latitude: null, base_longitude: null }), north(2))
    assert.equal(noBase.amount, null)
    assert.equal(noBase.round_trip_km, null)
})

test('sem modalidade gravada não há taxa e o total segue o serviço', () => {
    assert.equal(quoteTravelFee(settings(), north(2)), null)
    assert.equal(quoteTravelFee(settings({ travel_fee_mode: 'on_request' }), north(2)), null)
    assert.equal(totalPrice(80, null), 80)
    assert.equal(publicTravelFee(settings()), null)
})

test('o perfil público traz a modalidade e o valor', () => {
    assert.deepEqual(publicTravelFee(settings({ travel_fee_mode: 'included' })), { mode: 'included', amount: 0 })
    assert.deepEqual(publicTravelFee(settings({ travel_fee_mode: 'fixed', travel_fee_fixed: '15.00' })), { mode: 'fixed', amount: 15 })
    assert.deepEqual(publicTravelFee(settings({ travel_fee_mode: 'per_km', travel_fee_per_km: '2.50' })), { mode: 'per_km', amount: 2.5 })
    // Modalidade sem valor válido não aparece.
    assert.equal(publicTravelFee(settings({ travel_fee_mode: 'fixed', travel_fee_fixed: null })), null)
})

test('absurd distance stays to be agreed instead of overflowing the stored amount', () => {
    // Antípoda da base: dezenas de milhares de km de ida e volta.
    const quote = quoteTravelFee(settings({ travel_fee_mode: 'per_km', travel_fee_per_km: '5000.00' }), { latitude: 30.03, longitude: 128.78 })
    assert.deepEqual(quote, { mode: 'per_km', amount: null, per_km: 5000, round_trip_km: null })
    assert.equal(totalPrice(80, quote), null)
})
