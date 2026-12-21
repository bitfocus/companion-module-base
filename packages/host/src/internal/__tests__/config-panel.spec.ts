import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CompanionConfigPanelContext, SomeCompanionConfigField } from '@companion-module/base'
import type { HostConfigPanelUpdate } from '../../context.js'
import { CONFIG_PANEL_FLUSH_INTERVAL, CONFIG_PANEL_LEAK_THRESHOLD, ConfigPanelSessionRunner } from '../config-panel.js'

const fields: SomeCompanionConfigField[] = [
	{ id: 'info', type: 'static-text', label: '', width: 12, value: '' },
	{ id: 'device', type: 'dropdown', label: 'Device', width: 6, choices: [], default: '', dynamicChoices: true },
	{ id: 'inputs', type: 'multidropdown', label: 'Inputs', width: 6, choices: [], default: [], dynamicChoices: true },
	{ id: 'mode', type: 'dropdown', label: 'Mode', width: 6, choices: [], default: '' },
	{ id: 'host', type: 'textinput', label: 'Host', width: 6 },
]

describe('ConfigPanelSessionRunner', () => {
	let warnings: string[]
	let errors: string[]
	let contexts: CompanionConfigPanelContext[]
	let handler: ReturnType<typeof vi.fn<(ctx: CompanionConfigPanelContext) => void | Promise<void>>>
	let send: ReturnType<typeof vi.fn<(update: HostConfigPanelUpdate) => void>>
	let runner: ConfigPanelSessionRunner

	beforeEach(() => {
		vi.useFakeTimers()
		warnings = []
		errors = []
		global.COMPANION_LOGGER = (_source, level, message) => {
			if (level === 'warn') warnings.push(message)
			if (level === 'error') errors.push(message)
		}

		contexts = []
		handler = vi.fn((ctx) => {
			contexts.push(ctx)
		})
		send = vi.fn<(update: HostConfigPanelUpdate) => void>()
		runner = new ConfigPanelSessionRunner(fields, handler, send)
	})
	afterEach(() => {
		vi.useRealTimers()
		global.COMPANION_LOGGER = undefined
	})

	it('start: calls the handler with a live signal', () => {
		runner.start(1)

		expect(handler).toHaveBeenCalledTimes(1)
		expect(contexts[0].signal.aborted).toBe(false)
	})

	it('start: throws while a session is running', () => {
		runner.start(1)

		expect(() => runner.start(2)).toThrow('already running')
		expect(handler).toHaveBeenCalledTimes(1)
	})

	it('start: a throwing or rejecting handler is logged, and the session keeps running', async () => {
		handler.mockImplementationOnce(() => {
			throw new Error('sync fail')
		})
		runner.start(1)
		expect(errors).toEqual([expect.stringContaining('sync fail')])
		runner.stop(1)

		handler.mockImplementationOnce(async (ctx) => {
			contexts.push(ctx)
			throw new Error('async fail')
		})
		runner.start(2)
		await vi.runAllTimersAsync()
		expect(errors).toEqual([expect.stringContaining('sync fail'), expect.stringContaining('async fail')])

		contexts[0].updateText('info', 'still running')
		await vi.runAllTimersAsync()
		expect(send).toHaveBeenCalledWith({ sessionId: 2, choices: {}, text: { info: 'still running' } })
	})

	it('stop: aborts the session, so a new one can start', () => {
		runner.start(1)
		runner.stop(1)

		expect(contexts[0].signal.aborted).toBe(true)

		runner.start(2)
		expect(handler).toHaveBeenCalledTimes(2)
		expect(contexts[1].signal.aborted).toBe(false)
	})

	it('stop: ignores a different session id', () => {
		runner.start(2)
		runner.stop(1)

		expect(contexts[0].signal.aborted).toBe(false)
	})

	it('destroy: aborts the running session', () => {
		runner.start(1)
		runner.destroy()

		expect(contexts[0].signal.aborted).toBe(true)
	})

	it('batches updates, with the latest value of each field', async () => {
		runner.start(7)
		const ctx = contexts[0]

		ctx.updateChoices('device', [{ id: 'a', label: 'A' }])
		ctx.updateChoices('device', [{ id: 'b', label: 'B' }])
		ctx.updateChoices('inputs', [])
		ctx.updateText('info', 'one')
		ctx.updateText('info', 'two')

		expect(send).toHaveBeenCalledTimes(0)
		await vi.advanceTimersByTimeAsync(CONFIG_PANEL_FLUSH_INTERVAL)

		expect(send).toHaveBeenCalledTimes(1)
		expect(send).toHaveBeenCalledWith({
			sessionId: 7,
			choices: { device: [{ id: 'b', label: 'B' }], inputs: [] },
			text: { info: 'two' },
		})

		// The next update starts a new batch
		ctx.updateText('info', 'three')
		await vi.advanceTimersByTimeAsync(CONFIG_PANEL_FLUSH_INTERVAL)
		expect(send).toHaveBeenCalledTimes(2)
		expect(send).toHaveBeenLastCalledWith({ sessionId: 7, choices: {}, text: { info: 'three' } })
	})

	it('does not delay a batch for updates which keep arriving', async () => {
		runner.start(1)
		const ctx = contexts[0]

		for (let i = 0; i < 10; i++) {
			ctx.updateText('info', `${i}`)
			await vi.advanceTimersByTimeAsync(CONFIG_PANEL_FLUSH_INTERVAL / 4)
		}

		expect(send.mock.calls.length).toBeGreaterThanOrEqual(2)
	})

	it('drops updates for fields which are not dynamic dropdowns or static-text, with a warning', async () => {
		runner.start(1)
		const ctx = contexts[0]

		ctx.updateChoices('mode', [])
		ctx.updateChoices('host', [])
		ctx.updateChoices('missing', [])
		ctx.updateChoices('device', 'nope' as any)
		ctx.updateText('device', 'text')

		await vi.runAllTimersAsync()
		expect(send).toHaveBeenCalledTimes(0)
		expect(warnings).toHaveLength(5)
	})

	it('ignores calls after the session is aborted, including a pending batch', async () => {
		runner.start(1)
		const ctx = contexts[0]

		ctx.updateText('info', 'pending')
		runner.stop(1)
		ctx.updateText('info', 'late')
		ctx.updateChoices('device', [])

		await vi.runAllTimersAsync()
		expect(send).toHaveBeenCalledTimes(0)
		expect(warnings).toEqual([])
	})

	it('warns once about calls long after the session was aborted, as the module may have leaked its work', async () => {
		runner.start(1)
		const ctx = contexts[0]
		runner.stop(1)

		// Shortly after is expected, as the module may be part way through something
		ctx.updateText('info', 'soon after')
		await vi.advanceTimersByTimeAsync(CONFIG_PANEL_LEAK_THRESHOLD)
		ctx.updateText('info', 'at the threshold')
		expect(warnings).toEqual([])

		await vi.advanceTimersByTimeAsync(1)
		ctx.updateChoices('device', [])
		ctx.updateText('info', 'again')

		expect(warnings).toEqual([expect.stringContaining('updateChoices was called 10s after the config panel closed')])
		expect(send).toHaveBeenCalledTimes(0)
	})
})
