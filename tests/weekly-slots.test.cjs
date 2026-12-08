const { test } = require('node:test')
const assert = require('node:assert/strict')
const slots = require('../dist/modules/provider/weekly-availability.slots')
const travel = require('../dist/modules/provider/travel-estimate')

const openMonday = {
    enabled: true,
    start: '09:00',
    end: '13:00',
    break_start: null,
    break_end: null,
}

test('monday slots keep the chosen gap between 60 minute services', () => {
    assert.equal(slots.weekdayOf('2026-11-02'), 'mon')
    const gap30 = slots.generateStartMinutes({
        day: openMonday,
        durationMinutes: 60,
        travelGapMinutes: 30,
    }).map(slots.minutesToClock)
    const gap15 = slots.generateStartMinutes({
        day: openMonday,
        durationMinutes: 60,
        travelGapMinutes: 15,
    }).map(slots.minutesToClock)
    assert.deepEqual(gap30, ['09:00', '10:30', '12:00'])
    assert.deepEqual(gap15, ['09:00', '10:15', '11:30'])
})

test('a disabled day offers no slot', () => {
    const starts = slots.generateStartMinutes({
        day: { enabled: false, start: '09:00', end: '13:00', break_start: null, break_end: null },
        durationMinutes: 60,
        travelGapMinutes: 30,
    })
    assert.deepEqual(starts, [])
})

test('end before start and a break outside the day are invalid', () => {
    assert.equal(
        slots.dayIssue({ enabled: true, start: '18:00', end: '09:00', break_start: null, break_end: null }, 'segunda-feira'),
        'O fim de segunda-feira precisa ser depois do início.',
    )
    assert.equal(
        slots.dayIssue({ enabled: true, start: '09:00', end: '12:00', break_start: '13:00', break_end: '14:00' }, 'segunda-feira'),
        'O intervalo de segunda-feira precisa ficar dentro da jornada.',
    )
})

test('manual time outside the routine is not covered and an occupied slot is skipped', () => {
    assert.equal(slots.routineCovers(openMonday, 14 * 60, 14 * 60 + 30), false)
    assert.equal(slots.routineCovers(openMonday, 9 * 60 + 30, 10 * 60), true)
    const starts = slots.generateStartMinutes({
        day: openMonday,
        durationMinutes: 60,
        travelGapMinutes: 30,
        occupied: [{ start: 9 * 60, end: 10 * 60 }],
    }).map(slots.minutesToClock)
    assert.deepEqual(starts, ['10:30', '12:00'])
})

test('appointments require the whole travel gap before and after, blocks only their interval', () => {
    const futureAppointment = slots.generateStartMinutes({
        day: openMonday, durationMinutes: 60, travelGapMinutes: 30,
        occupied: [{ start: 10 * 60 + 15, end: 11 * 60 }],
    }).map(slots.minutesToClock)
    assert.deepEqual(futureAppointment, ['11:30'])
    const block = slots.generateStartMinutes({
        day: openMonday, durationMinutes: 60, travelGapMinutes: 30,
        occupied: [{ start: 10 * 60, end: 11 * 60, travel: false }],
    }).map(slots.minutesToClock)
    assert.deepEqual(block, ['09:00', '11:00'])
    assert.equal(slots.intervalConflicts(9 * 60, 10 * 60, { start: 10 * 60 + 30, end: 11 * 60 }, 30), false)
    assert.equal(slots.intervalConflicts(9 * 60, 10 * 60, { start: 10 * 60 + 29, end: 11 * 60 }, 30), true)
})

test('cross-midnight occupancy is retained and invalid calendar dates are rejected', () => {
    assert.equal(slots.weekdayOf('2026-02-30'), null)
    assert.equal(slots.weekdayOf('2026-11-31'), null)
    const result = slots.generateStartMinutes({
        day: { ...openMonday, start: '00:00', end: '03:00' },
        durationMinutes: 30, travelGapMinutes: 30,
        occupied: [{ start: -30, end: 30 }],
    }).map(slots.minutesToClock)
    assert.deepEqual(result, ['01:00', '02:00'])
})

test('a service must fit fully before the break and before the end of the day', () => {
    const result = slots.generateStartMinutes({
        day: { ...openMonday, end: '16:00', break_start: '12:00', break_end: '13:00' },
        durationMinutes: 90, travelGapMinutes: 30,
    }).map(slots.minutesToClock)
    assert.deepEqual(result, ['09:00', '13:00'])
})

test('plano 036: the block is travel there, service, travel back and a 10% margin in steps of 5', () => {
    assert.deepEqual(slots.appointmentBlock(60, 30), { before: 30, after: 45, total: 135 })
    assert.deepEqual(slots.appointmentBlock(60, 15), { before: 15, after: 25, total: 100 })
    // 70 minutes would give 7.000000000000001 with a float ratio; integer math keeps 10.
    assert.deepEqual(slots.appointmentBlock(40, 15), { before: 15, after: 25, total: 80 })
})

test('plano 036: crossing blocks warn about travel, without changing the slots', () => {
    const occupied = [{ start: 9 * 60, end: 10 * 60, travelMinutes: 15 }]
    // 09:00-10:00 with 15 min of travel occupies 08:45-10:25; a request at 10:30 with 30 min starts its block at 10:00.
    assert.deepEqual(slots.scheduleWarnings({
        target: { start: 10 * 60 + 30, end: 11 * 60 + 30, travelMinutes: 30 }, travelGapMinutes: 30, occupied,
    }), [{ kind: 'travel', otherStart: 9 * 60 }])
    // With 15 min each way, the blocks only touch at 10:25.
    assert.deepEqual(slots.scheduleWarnings({
        target: { start: 10 * 60 + 40, end: 11 * 60 + 40, travelMinutes: 15 }, travelGapMinutes: 30, occupied,
    }), [])
    // Without a stored estimate, the routine gap is used for both sides.
    assert.deepEqual(slots.scheduleWarnings({
        target: { start: 10 * 60 + 40, end: 11 * 60 + 40 }, travelGapMinutes: 30, occupied: [{ start: 9 * 60, end: 10 * 60 }],
    }), [{ kind: 'travel', otherStart: 9 * 60 }])
    // Manual blocks never warn: they already stop the service itself.
    assert.deepEqual(slots.scheduleWarnings({
        target: { start: 10 * 60 + 40, end: 11 * 60 + 40 }, travelGapMinutes: 30,
        occupied: [{ start: 9 * 60, end: 10 * 60 + 30, travel: false }],
    }), [])
    // The routine keeps offering the same starts as before the estimate.
    assert.deepEqual(slots.generateStartMinutes({
        day: openMonday, durationMinutes: 60, travelGapMinutes: 30, occupied,
    }).map(slots.minutesToClock), ['10:30', '12:00'])
})

test('plano 036: above 12 hours of blocks the day warns (AC-03)', () => {
    // 410 min + 60 travel = 470, margin 50: 520. With a 200 min block the day reaches exactly 720.
    assert.equal(slots.dayLoadMinutes([{ start: 7 * 60, end: 7 * 60 + 410 }], 30), 520)
    const target = { start: 16 * 60, end: 18 * 60 }
    assert.deepEqual(slots.scheduleWarnings({ target, travelGapMinutes: 30, occupied: [{ start: 7 * 60, end: 7 * 60 + 410 }] }), [])
    assert.deepEqual(slots.scheduleWarnings({ target, travelGapMinutes: 30, occupied: [{ start: 7 * 60, end: 7 * 60 + 411 }] }), [
        { kind: 'daily_cap', loadMinutes: 721, capMinutes: 720 },
    ])
    // Manual blocks and the previous day's appointments do not count toward the cap.
    assert.equal(slots.dayLoadMinutes([
        { start: 8 * 60, end: 20 * 60, travel: false },
        { start: -60, end: 30 },
    ], 30), 0)
})

test('travel estimate uses distance, detour factor and transport mode, in steps of 5', () => {
    assert.equal(travel.estimateTravelMinutes(0, 'vehicle'), 10)
    assert.equal(travel.estimateTravelMinutes(3, 'vehicle'), 20)
    assert.equal(travel.estimateTravelMinutes(10, 'vehicle'), 40)
    assert.equal(travel.estimateTravelMinutes(3, 'public_transport'), 30)
    assert.equal(travel.estimateTravelMinutes(10, 'public_transport'), 70)
    assert.equal(travel.estimateTravelMinutes(500, 'public_transport'), 240)
    const km = travel.distanceKm({ latitude: -23.55, longitude: -46.63 }, { latitude: -23.5, longitude: -46.63 })
    assert.ok(Math.abs(km - 5.56) < 0.01)
    assert.equal(travel.isTravelMode('vehicle'), true)
    assert.equal(travel.isTravelMode('bike'), false)
})
