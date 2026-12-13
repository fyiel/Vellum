import assert from 'node:assert/strict'
import { test } from 'node:test'

const { fxLabel } = await import('../src/lib/fx.js')

test('leaves LP alone', () => {
    assert.equal(fxLabel(1172, 'LP'), '')
    assert.equal(fxLabel(15, 'lp'), '')
})

test('estimates won in usd without an lp suffix', () => {
    const label = fxLabel(1320000, 'won')
    assert.match(label, /^≈ \$/)
    assert.doesNotMatch(label, /LP|₩/)
})

test('accepts every won spelling', () => {
    for (const unit of ['won', 'KRW', '원']) assert.match(fxLabel(1320000, unit), /^≈ \$/)
})
