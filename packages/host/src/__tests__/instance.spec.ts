import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	InstanceBase,
	type CompanionConfigPanelContext,
	type CompanionStaticConfigFields,
	type CompanionUntrustedCertificate,
	type InstanceTypes,
	type SomeCompanionConfigField,
} from '@companion-module/base'
import moduleApiPkg from '@companion-module/base/package.json' with { type: 'json' }
import type { ModuleHostContext } from '../context.js'
import { InstanceWrapper, type InitMessage } from '../instance.js'

const latestModuleApiVersion = moduleApiPkg.version

function createDeferred<T = void>() {
	let resolve!: (value: T) => void
	let reject!: (reason: unknown) => void
	const promise = new Promise<T>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

function createMockHost(): ModuleHostContext<any, any> {
	return {
		setStatus: vi.fn(),
		setActionDefinitions: vi.fn(),
		setFeedbackDefinitions: vi.fn(),
		setVariableDefinitions: vi.fn(),
		setPresetDefinitions: vi.fn(),
		setCompositeElementDefinitions: vi.fn(),
		setVariableValues: vi.fn(),
		updateFeedbackValues: vi.fn(),
		saveConfig: vi.fn(),
		reportUntrustedCertificate: vi.fn(),
		sendOSC: vi.fn(),
		recordAction: vi.fn(),
		setCustomVariable: vi.fn(),
		updateConfigPanel: vi.fn(),
		sharedUdpSocketJoin: vi.fn(),
		sharedUdpSocketLeave: vi.fn(),
		sharedUdpSocketSend: vi.fn(),
	}
}

/** The lifecycle methods of the module, replaced per test to control their behaviour */
interface ModuleLifecycle {
	init: (config: any, isFirstInit: boolean, secrets: any) => Promise<void>
	destroy: () => Promise<void>
	configUpdated: (config: any, secrets: any) => Promise<void>
}

function createInstance(lifecycle: ModuleLifecycle) {
	class TestInstance extends InstanceBase<InstanceTypes> {
		async init(config: any, isFirstInit: boolean, secrets: any): Promise<void> {
			return lifecycle.init(config, isFirstInit, secrets)
		}
		async destroy(): Promise<void> {
			return lifecycle.destroy()
		}
		async configUpdated(config: any, secrets: any): Promise<void> {
			return lifecycle.configUpdated(config, secrets)
		}
		getConfigFields(): SomeCompanionConfigField[] {
			return []
		}
	}

	return new InstanceWrapper<InstanceTypes>('test-id', createMockHost(), TestInstance, [], null, latestModuleApiVersion)
}

function createInitMessage(label = 'my-label'): InitMessage {
	return {
		label,
		isFirstInit: false,
		config: { a: 1 },
		secrets: { b: 2 },
		lastUpgradeIndex: -1,
	}
}

describe('InstanceWrapper lifecycle', () => {
	let lifecycle: {
		init: ReturnType<typeof vi.fn<ModuleLifecycle['init']>>
		destroy: ReturnType<typeof vi.fn<ModuleLifecycle['destroy']>>
		configUpdated: ReturnType<typeof vi.fn<ModuleLifecycle['configUpdated']>>
	}

	const originalTitle = process.title

	beforeEach(() => {
		lifecycle = {
			init: vi.fn(async () => {}),
			destroy: vi.fn(async () => {}),
			configUpdated: vi.fn(async () => {}),
		}
	})
	afterEach(() => {
		process.title = originalTitle
	})

	it('init: passes config to the module and returns the response', async () => {
		const wrapper = createInstance(lifecycle)

		const res = await wrapper.init(createInitMessage())

		expect(lifecycle.init).toHaveBeenCalledTimes(1)
		expect(lifecycle.init).toHaveBeenCalledWith({ a: 1 }, false, { b: 2 })
		expect(res).toEqual({
			hasHttpHandler: false,
			hasRecordActionsHandler: false,
			newUpgradeIndex: -1,
			disableNewConfigLayout: false,
			staticConfigFields: null,
			hasConfigPanelHandler: false,
			updatedConfig: { a: 1 },
			updatedSecrets: { b: 2 },
		})
	})

	it('init: rejects a second init', async () => {
		const wrapper = createInstance(lifecycle)

		await wrapper.init(createInitMessage())
		await expect(wrapper.init(createInitMessage())).rejects.toThrow('Already initialized')

		expect(lifecycle.init).toHaveBeenCalledTimes(1)
	})

	it('destroy/configUpdate: reject before init', async () => {
		const wrapper = createInstance(lifecycle)

		await expect(wrapper.destroy()).rejects.toThrow('Not initialized')
		await expect(wrapper.configUpdateAndLabel('label', {}, {})).rejects.toThrow('Not initialized')

		expect(lifecycle.destroy).toHaveBeenCalledTimes(0)
		expect(lifecycle.configUpdated).toHaveBeenCalledTimes(0)
	})

	it('init: a failed init rejects with the module error, and can be retried', async () => {
		const traceSpy = vi.spyOn(console, 'trace').mockImplementation(() => {})
		try {
			const wrapper = createInstance(lifecycle)

			lifecycle.init.mockRejectedValueOnce(new Error('module init failed'))
			await expect(wrapper.init(createInitMessage())).rejects.toThrow('module init failed')

			// The instance must not be considered initialized
			await expect(wrapper.destroy()).rejects.toThrow('Not initialized')

			// The queue must not be stuck, so a retry works
			await expect(wrapper.init(createInitMessage())).resolves.toBeTruthy()
			expect(lifecycle.init).toHaveBeenCalledTimes(2)

			await wrapper.destroy()
			expect(lifecycle.destroy).toHaveBeenCalledTimes(1)
		} finally {
			traceSpy.mockRestore()
		}
	})

	it('runs lifecycle calls one at a time, in the order they were made', async () => {
		const wrapper = createInstance(lifecycle)

		const events: string[] = []
		const initDeferred = createDeferred()
		const configDeferred = createDeferred()

		lifecycle.init.mockImplementation(async () => {
			events.push('init:start')
			await initDeferred.promise
			events.push('init:end')
		})
		lifecycle.configUpdated.mockImplementation(async (config) => {
			events.push(`configUpdated:start:${config.v}`)
			await configDeferred.promise
			events.push(`configUpdated:end:${config.v}`)
		})
		lifecycle.destroy.mockImplementation(async () => {
			events.push('destroy')
		})

		// Fire all the calls without waiting for each other
		const initPromise = wrapper.init(createInitMessage())
		const update1Promise = wrapper.configUpdateAndLabel('label1', { v: 1 }, {})
		const update2Promise = wrapper.configUpdateAndLabel('label2', { v: 2 }, {})
		const destroyPromise = wrapper.destroy()

		// Let anything that isn't blocked run
		await new Promise((resolve) => setTimeout(resolve, 10))
		expect(events).toEqual(['init:start'])

		initDeferred.resolve()
		await initPromise
		await new Promise((resolve) => setTimeout(resolve, 10))
		expect(events).toEqual(['init:start', 'init:end', 'configUpdated:start:1'])

		configDeferred.resolve()
		await Promise.all([update1Promise, update2Promise, destroyPromise])

		expect(events).toEqual([
			'init:start',
			'init:end',
			'configUpdated:start:1',
			'configUpdated:end:1',
			'configUpdated:start:2',
			'configUpdated:end:2',
			'destroy',
		])
	})

	it('a failing call does not block the calls queued behind it', async () => {
		const wrapper = createInstance(lifecycle)
		await wrapper.init(createInitMessage())

		const updateDeferred = createDeferred()
		lifecycle.configUpdated.mockImplementationOnce(async () => {
			await updateDeferred.promise
			throw new Error('config update failed')
		})

		const updatePromise = wrapper.configUpdateAndLabel('label', { v: 1 }, {})
		const destroyPromise = wrapper.destroy()

		updateDeferred.resolve()
		await expect(updatePromise).rejects.toThrow('config update failed')
		await expect(destroyPromise).resolves.toBeUndefined()
		expect(lifecycle.destroy).toHaveBeenCalledTimes(1)
	})

	it('can be re-initialized after destroy', async () => {
		const wrapper = createInstance(lifecycle)

		await wrapper.init(createInitMessage())
		await wrapper.destroy()
		await wrapper.init(createInitMessage())

		expect(lifecycle.init).toHaveBeenCalledTimes(2)
		expect(lifecycle.destroy).toHaveBeenCalledTimes(1)
	})
})

describe('InstanceWrapper config fields', () => {
	const staticFields: SomeCompanionConfigField[] = [
		{ id: 'host', type: 'textinput', label: 'Host', width: 6, default: '10.0.0.1' },
		{ id: 'password', type: 'secret-text', label: 'Password', width: 6, default: 'abc' },
		{ id: 'info', type: 'static-text', label: '', width: 12, value: '' },
		{ id: 'device', type: 'dropdown', label: 'Device', width: 6, choices: [], default: '', dynamicChoices: true },
	]

	let warnings: string[]
	beforeEach(() => {
		warnings = []
		global.COMPANION_LOGGER = (_source, level, message) => {
			if (level === 'warn') warnings.push(message)
		}
	})
	afterEach(() => {
		global.COMPANION_LOGGER = undefined
	})

	function createConfigInstance(
		staticConfigFields: SomeCompanionConfigField[] | null,
		members: {
			init?: (config: any) => Promise<void>
			getConfigFields?: () => SomeCompanionConfigField[]
			handleConfigPanel?: (ctx: CompanionConfigPanelContext) => void
		},
	) {
		class TestInstance extends InstanceBase<InstanceTypes> {
			async init(): Promise<void> {}
			async destroy(): Promise<void> {}
			async configUpdated(): Promise<void> {}
		}
		Object.assign(TestInstance.prototype, members)

		const saveConfig = vi.fn()
		const updateConfigPanel = vi.fn()
		const reportUntrustedCertificate = vi.fn()
		const host = { ...createMockHost(), saveConfig, updateConfigPanel, reportUntrustedCertificate }
		const wrapper = new InstanceWrapper<InstanceTypes>(
			'test-id',
			host,
			TestInstance,
			[],
			staticConfigFields,
			latestModuleApiVersion,
		)
		return { wrapper, saveConfig, updateConfigPanel, reportUntrustedCertificate }
	}

	it('static fields: used for the defaults on first init, without calling getConfigFields', async () => {
		const getConfigFields = vi.fn(() => [])
		const { wrapper, saveConfig } = createConfigInstance(staticFields, {
			getConfigFields,
			handleConfigPanel: () => {},
		})

		const res = await wrapper.init({ ...createInitMessage(), isFirstInit: true })

		expect(getConfigFields).toHaveBeenCalledTimes(0)
		expect(saveConfig).toHaveBeenCalledWith({ host: '10.0.0.1', device: '' }, { password: 'abc' })
		expect(res.staticConfigFields).toEqual(staticFields)
	})

	it('static fields: the module changing its first-init config does not change the fields', async () => {
		const inputs: SomeCompanionConfigField = {
			id: 'inputs',
			type: 'multidropdown',
			label: 'Inputs',
			width: 6,
			choices: [],
			default: [],
		}
		const { wrapper, saveConfig } = createConfigInstance([inputs], {})

		await wrapper.init({ ...createInitMessage(), isFirstInit: true })
		saveConfig.mock.calls[0][0].inputs.push('a')

		await expect(wrapper.getConfigFields()).resolves.toEqual([{ ...inputs, default: [] }])
	})

	it('static fields: returned by getConfigFields, and getConfigFields of the module is ignored with a warning', async () => {
		const getConfigFields = vi.fn(() => [])
		const { wrapper } = createConfigInstance(staticFields, { getConfigFields, handleConfigPanel: () => {} })

		await expect(wrapper.getConfigFields()).resolves.toEqual(staticFields)
		expect(getConfigFields).toHaveBeenCalledTimes(0)
		expect(warnings).toEqual([expect.stringContaining('getConfigFields is ignored')])
	})

	it('static fields: duplicate ids are dropped with a warning', async () => {
		const { wrapper } = createConfigInstance([...staticFields, { ...staticFields[0], label: 'Again' }], {
			handleConfigPanel: () => {},
		})

		await expect(wrapper.getConfigFields()).resolves.toEqual(staticFields)
		expect(warnings).toEqual([expect.stringContaining('The ids: host')])
	})

	it('legacy: getConfigFields of the module is used, without dynamicChoices', async () => {
		const { wrapper } = createConfigInstance(null, { getConfigFields: () => staticFields })

		const fields = await wrapper.getConfigFields()

		expect(fields.map((f) => f.id)).toEqual(['host', 'password', 'info', 'device'])
		expect(fields[3]).not.toHaveProperty('dynamicChoices')
		expect(warnings).toEqual([])
	})

	it('legacy: a handleConfigPanel is ignored with a warning', () => {
		createConfigInstance(null, { getConfigFields: () => [], handleConfigPanel: () => {} })

		expect(warnings).toEqual([expect.stringContaining('handleConfigPanel is ignored')])
	})

	it('config panel: only offered with static fields and a handleConfigPanel', async () => {
		const withHandler = createConfigInstance(staticFields, { handleConfigPanel: () => {} })
		await expect(withHandler.wrapper.init(createInitMessage())).resolves.toMatchObject({ hasConfigPanelHandler: true })

		const withoutHandler = createConfigInstance(staticFields, {})
		await expect(withoutHandler.wrapper.init(createInitMessage())).resolves.toMatchObject({
			hasConfigPanelHandler: false,
		})
		await expect(withoutHandler.wrapper.startConfigPanel(1)).rejects.toThrow('not supported')
	})

	it('config panel: dynamicChoices is ignored with a warning when there is no handleConfigPanel', async () => {
		const { wrapper } = createConfigInstance(staticFields, {})

		const fields = await wrapper.getConfigFields()

		expect(fields[3]).not.toHaveProperty('dynamicChoices')
		expect(warnings).toEqual([expect.stringContaining('device have dynamicChoices')])
	})

	it('buttons: dropped on the legacy path', async () => {
		const { wrapper } = createConfigInstance(null, {
			getConfigFields: () => [...staticFields, { id: 'rescan', type: 'button', label: 'Rescan' }],
		})

		const fields = await wrapper.getConfigFields()

		expect(fields.map((f) => f.id)).toEqual(['host', 'password', 'info', 'device'])
	})

	it('buttons: dropped with a warning when there is no handleConfigPanel', async () => {
		const { wrapper } = createConfigInstance([{ id: 'rescan', type: 'button', label: 'Rescan' }], {})

		await expect(wrapper.getConfigFields()).resolves.toEqual([])
		expect(warnings).toEqual([expect.stringContaining('rescan are buttons')])
	})

	it('buttons: a press runs the handler registered in the session', async () => {
		const pressed = vi.fn()
		const { wrapper } = createConfigInstance(
			[...staticFields, { id: 'rescan', type: 'button', label: 'Rescan', disabledWhileDirty: true }],
			{
				handleConfigPanel: (ctx) => {
					ctx.onButtonPress('rescan', pressed)
				},
			},
		)
		await wrapper.init(createInitMessage())

		await expect(wrapper.getConfigFields()).resolves.toContainEqual({
			id: 'rescan',
			type: 'button',
			label: 'Rescan',
			disabledWhileDirty: true,
		})

		await wrapper.startConfigPanel(2)
		await wrapper.pressConfigPanelButton(2, 'rescan')
		expect(pressed).toHaveBeenCalledTimes(1)

		await expect(createConfigInstance(staticFields, {}).wrapper.pressConfigPanelButton(1, 'rescan')).rejects.toThrow(
			'not supported',
		)
	})

	describe('tls-trust', () => {
		const tlsFields: SomeCompanionConfigField[] = [
			{ id: 'host', type: 'textinput', label: 'Host', default: '' },
			{ id: 'tlsTrust', type: 'tls-trust', label: 'TLS certificate' },
		]
		const certificate: CompanionUntrustedCertificate = {
			host: '10.0.0.1',
			port: 443,
			publicKey: 'a'.repeat(64),
			fingerprint: 'b'.repeat(64),
			reason: 'self-signed',
		}

		async function createTlsInstance() {
			const modules: InstanceBase<InstanceTypes>[] = []
			const result = createConfigInstance(tlsFields, {
				async init(this: InstanceBase<InstanceTypes>) {
					modules.push(this)
				},
			})
			await result.wrapper.init(createInitMessage())
			return { ...result, module: modules[0] }
		}

		it('starts as verify on first init', async () => {
			const { wrapper, saveConfig } = createConfigInstance(tlsFields, {})

			await wrapper.init({ ...createInitMessage(), isFirstInit: true })

			expect(saveConfig).toHaveBeenCalledWith({ host: '', tlsTrust: { mode: 'verify' } }, {})
		})

		it('dropped on the legacy path, with a warning', async () => {
			const { wrapper } = createConfigInstance(null, { getConfigFields: () => tlsFields })

			await expect(wrapper.getConfigFields()).resolves.toEqual([tlsFields[0]])
			await expect(wrapper.getConfigFields()).resolves.toEqual([tlsFields[0]])
			expect(warnings).toEqual([expect.stringContaining('tls-trust config fields are only supported')])
		})

		it('forwards a report and its clearing, but not repeats', async () => {
			const { module, reportUntrustedCertificate } = await createTlsInstance()

			// The first is always sent, as Companion may still have a report from before
			module.reportUntrustedCertificate('tlsTrust', null)
			module.reportUntrustedCertificate('tlsTrust', null)
			module.reportUntrustedCertificate('tlsTrust', certificate)
			module.reportUntrustedCertificate('tlsTrust', { ...certificate })
			module.reportUntrustedCertificate('tlsTrust', { ...certificate, reason: 'expired' })
			module.reportUntrustedCertificate('tlsTrust', null)
			module.reportUntrustedCertificate('tlsTrust', null)

			expect(reportUntrustedCertificate.mock.calls).toEqual([
				['tlsTrust', null],
				['tlsTrust', certificate],
				['tlsTrust', { ...certificate, reason: 'expired' }],
				['tlsTrust', null],
			])
		})

		it('ignores a report for a field which is not tls-trust', async () => {
			const { module, reportUntrustedCertificate } = await createTlsInstance()

			module.reportUntrustedCertificate('host', certificate)

			expect(reportUntrustedCertificate).not.toHaveBeenCalled()
			expect(warnings).toEqual([expect.stringContaining('not a tls-trust config field')])
		})

		it('sends a repeat again once the value of the field changed', async () => {
			const { wrapper, module, reportUntrustedCertificate } = await createTlsInstance()

			module.reportUntrustedCertificate('tlsTrust', certificate)

			// The label changing doesn't make Companion forget the report
			await wrapper.configUpdateAndLabel('new-label', { a: 1 }, {})
			module.reportUntrustedCertificate('tlsTrust', certificate)
			expect(reportUntrustedCertificate).toHaveBeenCalledTimes(1)

			await wrapper.configUpdateAndLabel('new-label', { a: 1, tlsTrust: { mode: 'any' } }, {})
			module.reportUntrustedCertificate('tlsTrust', certificate)
			expect(reportUntrustedCertificate).toHaveBeenCalledTimes(2)
		})

		it('sends a repeat again once the module saved another value for the field', async () => {
			const { module, reportUntrustedCertificate } = await createTlsInstance()

			module.reportUntrustedCertificate('tlsTrust', certificate)
			module.saveConfig({ a: 2 }, undefined)
			module.reportUntrustedCertificate('tlsTrust', certificate)
			expect(reportUntrustedCertificate).toHaveBeenCalledTimes(1)

			module.saveConfig({ tlsTrust: { mode: 'any' } }, undefined)
			module.reportUntrustedCertificate('tlsTrust', certificate)
			expect(reportUntrustedCertificate).toHaveBeenCalledTimes(2)
		})

		it('sends a clear after the value of the field changed, as a report may have crossed the change', async () => {
			const { wrapper, module, reportUntrustedCertificate } = await createTlsInstance()

			module.reportUntrustedCertificate('tlsTrust', null)
			await wrapper.configUpdateAndLabel('new-label', { a: 1, tlsTrust: { mode: 'any' } }, {})
			module.reportUntrustedCertificate('tlsTrust', null)

			expect(reportUntrustedCertificate.mock.calls).toEqual([
				['tlsTrust', null],
				['tlsTrust', null],
			])
		})

		it('sends a repeat again once the module changed the value in its config object and saved it', async () => {
			const configs: any[] = []
			const result = createConfigInstance(tlsFields, {
				async init(this: InstanceBase<InstanceTypes>, config: any) {
					configs.push(this, config)
				},
			})
			await result.wrapper.init(createInitMessage())
			const [module, config] = configs as [InstanceBase<InstanceTypes>, any]

			module.reportUntrustedCertificate('tlsTrust', certificate)
			config.tlsTrust = { mode: 'any' }
			module.saveConfig(config, undefined)
			module.reportUntrustedCertificate('tlsTrust', certificate)

			expect(result.reportUntrustedCertificate).toHaveBeenCalledTimes(2)
		})

		it('sends a repeat again after being initialized again', async () => {
			const { wrapper, module, reportUntrustedCertificate } = await createTlsInstance()

			module.reportUntrustedCertificate('tlsTrust', certificate)
			await wrapper.destroy()
			await wrapper.init(createInitMessage())
			module.reportUntrustedCertificate('tlsTrust', certificate)

			expect(reportUntrustedCertificate).toHaveBeenCalledTimes(2)
		})

		it('sends a report again when sending it failed', async () => {
			const { module, reportUntrustedCertificate } = await createTlsInstance()
			reportUntrustedCertificate.mockImplementationOnce(() => {
				throw new Error('send failed')
			})

			expect(() => module.reportUntrustedCertificate('tlsTrust', certificate)).toThrow('send failed')
			module.reportUntrustedCertificate('tlsTrust', certificate)

			expect(reportUntrustedCertificate).toHaveBeenCalledTimes(2)
		})
	})

	it('config panel: rejects a start before init', async () => {
		const { wrapper } = createConfigInstance(staticFields, { handleConfigPanel: () => {} })

		await expect(wrapper.startConfigPanel(1)).rejects.toThrow('Not initialized')
	})

	it('config panel: runs the session and sends its updates, until destroy aborts it', async () => {
		vi.useFakeTimers()
		try {
			let ctx: CompanionConfigPanelContext | undefined
			const { wrapper, updateConfigPanel } = createConfigInstance(staticFields, {
				handleConfigPanel: (c) => {
					ctx = c
				},
			})
			await wrapper.init(createInitMessage())

			await wrapper.startConfigPanel(4)
			ctx!.updateText('info', 'Searching')
			await vi.runAllTimersAsync()
			expect(updateConfigPanel).toHaveBeenCalledWith({
				sessionId: 4,
				choices: {},
				text: { info: 'Searching' },
				buttons: null,
			})

			await wrapper.destroy()
			expect(ctx!.signal.aborted).toBe(true)
		} finally {
			vi.useRealTimers()
		}
	})

	it('CompanionStaticConfigFields: keys secret fields by the secrets, and other fields by the config', () => {
		interface WithSecrets extends InstanceTypes {
			config: { host: string }
			secrets: { password: string }
		}
		interface WithoutSecrets extends InstanceTypes {
			config: { host: string }
			secrets: undefined
		}

		const valid: CompanionStaticConfigFields<WithSecrets> = [
			{ id: 'host', type: 'textinput', label: 'Host', width: 6 },
			{ id: 'password', type: 'secret-text', label: 'Password', width: 6 },
			{ id: 'anything', type: 'static-text', label: '', width: 12, value: '' },
		]
		const invalid: CompanionStaticConfigFields<WithSecrets> = [
			// @ts-expect-error not a config key
			{ id: 'typo', type: 'textinput', label: 'Host', width: 6 },
			// @ts-expect-error a secret must be keyed by the secrets
			{ id: 'host', type: 'secret-text', label: 'Host', width: 6 },
		]
		const noSecrets: CompanionStaticConfigFields<WithoutSecrets> = [
			// @ts-expect-error there are no secrets
			{ id: 'password', type: 'secret-text', label: 'Password', width: 6 },
		]
		const untyped: CompanionStaticConfigFields = [{ id: 'password', type: 'secret-text', label: 'Password', width: 6 }]

		expect([valid, invalid, noSecrets, untyped].map((fields) => fields.length)).toEqual([3, 2, 1, 1])
	})
})
