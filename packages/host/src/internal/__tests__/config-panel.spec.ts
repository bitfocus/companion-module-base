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
	{ id: 'rescan', type: 'button', label: 'Rescan' },
	{ id: 'refresh', type: 'button', label: 'Refresh', disabledWhileDirty: true },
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
		expect(send).toHaveBeenCalledWith({ sessionId: 2, choices: {}, text: { info: 'still running' }, buttons: null })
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
			buttons: null,
		})

		// The next update starts a new batch
		ctx.updateText('info', 'three')
		await vi.advanceTimersByTimeAsync(CONFIG_PANEL_FLUSH_INTERVAL)
		expect(send).toHaveBeenCalledTimes(2)
		expect(send).toHaveBeenLastCalledWith({ sessionId: 7, choices: {}, text: { info: 'three' }, buttons: null })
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

	describe('buttons', () => {
		it('sends the registered buttons, once they change', async () => {
			runner.start(1)
			const ctx = contexts[0]

			ctx.onButtonPress('rescan', () => {})
			ctx.onButtonPress('refresh', () => {})
			await vi.runAllTimersAsync()
			expect(send).toHaveBeenLastCalledWith({ sessionId: 1, choices: {}, text: {}, buttons: ['rescan', 'refresh'] })

			ctx.updateText('info', 'unchanged buttons')
			await vi.runAllTimersAsync()
			expect(send).toHaveBeenLastCalledWith({
				sessionId: 1,
				choices: {},
				text: { info: 'unchanged buttons' },
				buttons: null,
			})
		})

		it('runs the handler of a press, and resolves once it completes', async () => {
			runner.start(3)
			const ctx = contexts[0]

			let resolveHandler: () => void = () => {}
			const handler = vi.fn(async () => new Promise<void>((resolve) => (resolveHandler = resolve)))
			ctx.onButtonPress('rescan', handler)

			let done = false
			const press = runner.pressButton(3, 'rescan').then(() => (done = true))
			await vi.advanceTimersByTimeAsync(0)
			expect(handler).toHaveBeenCalledWith({ signal: ctx.signal })
			expect(done).toBe(false)

			resolveHandler()
			await press
			expect(done).toBe(true)
		})

		it('rejects a press when the handler fails', async () => {
			runner.start(1)
			contexts[0].onButtonPress('rescan', async () => {
				throw new Error('device offline')
			})

			await expect(runner.pressButton(1, 'rescan')).rejects.toThrow('device offline')
		})

		it('rejects a press while a press of the same button is running, but not of another', async () => {
			runner.start(1)
			const ctx = contexts[0]

			let resolveHandler: () => void = () => {}
			ctx.onButtonPress('rescan', async () => new Promise<void>((resolve) => (resolveHandler = resolve)))
			ctx.onButtonPress('refresh', () => {})

			const first = runner.pressButton(1, 'rescan')
			await expect(runner.pressButton(1, 'rescan')).rejects.toThrow('already running')
			await expect(runner.pressButton(1, 'refresh')).resolves.toBeUndefined()

			resolveHandler()
			await first

			// Once it has completed, the button can be pressed again
			const again = runner.pressButton(1, 'rescan')
			await vi.advanceTimersByTimeAsync(0)
			resolveHandler()
			await expect(again).resolves.toBeUndefined()
		})

		it('rejects a press of a button without a handler, or for another session', async () => {
			runner.start(1)
			contexts[0].onButtonPress('rescan', () => {})

			await expect(runner.pressButton(1, 'refresh')).rejects.toThrow('has no handler')
			await expect(runner.pressButton(2, 'rescan')).rejects.toThrow('not running')

			runner.stop(1)
			await expect(runner.pressButton(1, 'rescan')).rejects.toThrow('not running')
		})

		it('registering again replaces the handler, and the replaced one can not remove its replacement', async () => {
			runner.start(1)
			const ctx = contexts[0]
			const first = vi.fn()
			const second = vi.fn()

			const offFirst = ctx.onButtonPress('rescan', first)
			const offSecond = ctx.onButtonPress('rescan', second)
			offFirst()

			await runner.pressButton(1, 'rescan')
			expect(first).toHaveBeenCalledTimes(0)
			expect(second).toHaveBeenCalledTimes(1)

			offSecond()
			await vi.runAllTimersAsync()
			expect(send).toHaveBeenLastCalledWith({ sessionId: 1, choices: {}, text: {}, buttons: [] })
			await expect(runner.pressButton(1, 'rescan')).rejects.toThrow('has no handler')
		})

		it('registering the same handler again can not be removed by the first registration', async () => {
			runner.start(1)
			const ctx = contexts[0]
			const handler = vi.fn()

			const offFirst = ctx.onButtonPress('rescan', handler)
			const offSecond = ctx.onButtonPress('rescan', handler)
			offFirst()

			await runner.pressButton(1, 'rescan')
			expect(handler).toHaveBeenCalledTimes(1)

			offSecond()
			await expect(runner.pressButton(1, 'rescan')).rejects.toThrow('has no handler')
		})

		it('a press which is running when its handler is removed completes', async () => {
			runner.start(1)
			const ctx = contexts[0]

			let resolveHandler: () => void = () => {}
			const off = ctx.onButtonPress('rescan', async () => new Promise<void>((resolve) => (resolveHandler = resolve)))
			const press = runner.pressButton(1, 'rescan')
			off()

			resolveHandler()
			await expect(press).resolves.toBeUndefined()
		})

		it('aborts the signal of a running press when the session ends', async () => {
			runner.start(1)
			let pressSignal: AbortSignal | undefined
			contexts[0].onButtonPress('rescan', async ({ signal }) => {
				pressSignal = signal
				await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
			})

			const press = runner.pressButton(1, 'rescan')
			runner.stop(1)

			await expect(press).resolves.toBeUndefined()
			expect(pressSignal?.aborted).toBe(true)
		})

		it('drops registrations for fields which are not buttons, or after the session ended, with a warning', async () => {
			runner.start(1)
			const ctx = contexts[0]

			const off = ctx.onButtonPress('host', () => {})
			ctx.onButtonPress('missing', () => {})
			ctx.onButtonPress('rescan', 'nope' as any)
			off()
			expect(warnings).toHaveLength(3)

			runner.stop(1)
			ctx.onButtonPress('rescan', () => {})()

			await vi.runAllTimersAsync()
			expect(send).toHaveBeenCalledTimes(0)
			expect(warnings).toHaveLength(3)
		})
	})
})
