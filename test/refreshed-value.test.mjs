/* global describe beforeEach it */
import chai from 'chai'

import { create_refreshed_value } from '#api/refreshed-value.mjs'

const expect = chai.expect

describe('refreshed value', function () {
  let clock
  let loads
  let next_result

  const advance_seconds = (seconds) => {
    clock += seconds * 1000
  }

  const create = (options = {}) =>
    create_refreshed_value({
      name: 'test',
      load: async () => {
        loads += 1
        const result = next_result
        if (result instanceof Error) throw result
        return result
      },
      refresh_seconds: 60,
      max_age_seconds: 180,
      logger: () => {},
      now: () => clock,
      ...options
    })

  beforeEach(() => {
    clock = 1_000_000
    loads = 0
    next_result = { n: 1 }
  })

  it('loads on first get and serves the same object after', async () => {
    const value = create()
    const first = await value.get()
    const second = await value.get()
    expect(first).to.deep.equal({ n: 1 })
    expect(second).to.equal(first)
    expect(loads).to.equal(1)
  })

  it('shares one load among concurrent callers', async () => {
    const value = create()
    const results = await Promise.all([value.get(), value.get(), value.get()])
    expect(loads).to.equal(1)
    expect(results[1]).to.equal(results[0])
  })

  it('keeps the held value when a refresh fails, until it ages out', async () => {
    const value = create()
    await value.get()
    next_result = new Error('node down')
    advance_seconds(60)
    await value.refresh().catch(() => {})
    expect(await value.get()).to.deep.equal({ n: 1 })

    advance_seconds(121)
    let error
    await value.get().catch((caught) => {
      error = caught
    })
    expect(error.message).to.equal('node down')
    expect(value.peek()).to.equal(undefined)
  })

  it('loads again once the held value ages out', async () => {
    const value = create()
    await value.get()
    next_result = { n: 2 }
    advance_seconds(181)
    expect(await value.get()).to.deep.equal({ n: 2 })
    expect(loads).to.equal(2)
  })

  it('peek never loads', () => {
    const value = create()
    expect(value.peek()).to.equal(undefined)
    expect(loads).to.equal(0)
  })

  it('a load that throws synchronously does not wedge later loads', async () => {
    let throw_now = true
    const value = create({
      load: () => {
        loads += 1
        if (throw_now) throw new Error('sync')
        return { n: 3 }
      }
    })
    await value.get().catch(() => {})
    throw_now = false
    expect(await value.get()).to.deep.equal({ n: 3 })
  })

  it('start loads at once and on the interval, and stop ends it', async () => {
    const value = create({ refresh_seconds: 0.02 })
    const stop = value.start()
    await new Promise((resolve) => setTimeout(resolve, 70))
    stop()
    const loads_at_stop = loads
    expect(loads_at_stop).to.be.at.least(3)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(loads).to.equal(loads_at_stop)
  })
})
