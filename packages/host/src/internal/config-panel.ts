import {
	createModuleLogger,
	type CompanionConfigPanelButtonHandler,
	type CompanionConfigPanelContext,
	type DropdownChoice,
	type SomeCompanionConfigField,
} from '@companion-module/base'
import type { HostConfigPanelUpdate } from '../context.js'

/** How long updates are collected before being sent to the host, to bound the rate when a discovery floods in */
export const CONFIG_PANEL_FLUSH_INTERVAL = 100

/** An update this long after the session was aborted suggests the module didn't clean up after it */
export const CONFIG_PANEL_LEAK_THRESHOLD = 10000

type ConfigPanelHandler = (ctx: CompanionConfigPanelContext<any>) => void | Promise<void>

/** One registration of a button handler. Compared by identity, as the same handler can be registered again */
interface ButtonRegistration {
	readonly handler: CompanionConfigPanelButtonHandler
}

interface ConfigPanelSession {
	readonly id: number
	readonly controller: AbortController
	readonly pendingChoices: Map<string, DropdownChoice[]>
	readonly pendingText: Map<string, string>
	/** The registered handlers of the buttons, by field id */
	readonly buttonHandlers: Map<string, ButtonRegistration>
	/** The buttons with a press running */
	readonly runningPresses: Set<string>
	/** Whether the registered buttons changed since the last batch */
	buttonsChanged: boolean
	flushTimer: NodeJS.Timeout | null
	/** When the session was aborted, or null while it is running */
	abortedAt: number | null
	/** Whether a leak has been reported, so that it is only reported once */
	leakReported: boolean
}

/**
 * Runs the config panel session of a module: the host starts one while any config panel of the connection is open,
 * and the module pushes dropdown choices and static-text into it.
 */
export class ConfigPanelSessionRunner {
	readonly #logger = createModuleLogger('ConfigPanel')

	readonly #fields: ReadonlyMap<string, SomeCompanionConfigField>
	readonly #handler: ConfigPanelHandler
	readonly #send: (update: HostConfigPanelUpdate) => void

	#session: ConfigPanelSession | null = null

	constructor(
		fields: SomeCompanionConfigField[],
		handler: ConfigPanelHandler,
		send: (update: HostConfigPanelUpdate) => void,
	) {
		this.#fields = new Map(fields.map((field) => [field.id, field]))
		this.#handler = handler
		this.#send = send
	}

	start(sessionId: number): void {
		if (this.#session) throw new Error(`Config panel session ${this.#session.id} is already running`)

		const session: ConfigPanelSession = {
			id: sessionId,
			controller: new AbortController(),
			pendingChoices: new Map(),
			pendingText: new Map(),
			buttonHandlers: new Map(),
			runningPresses: new Set(),
			buttonsChanged: false,
			flushTimer: null,
			abortedAt: null,
			leakReported: false,
		}
		this.#session = session

		const ctx: CompanionConfigPanelContext<any> = {
			signal: session.controller.signal,
			updateChoices: (fieldId, choices) => {
				if (this.#isEnded(session, 'updateChoices')) return

				const field = this.#fields.get(fieldId)
				if (!field || (field.type !== 'dropdown' && field.type !== 'multidropdown') || !field.dynamicChoices) {
					this.#logger.warn(`updateChoices: "${fieldId}" is not a dropdown with dynamicChoices`)
					return
				}
				if (!Array.isArray(choices)) {
					this.#logger.warn(`updateChoices: the choices for "${fieldId}" are not an array`)
					return
				}

				session.pendingChoices.set(fieldId, choices)
				this.#scheduleFlush(session)
			},
			updateText: (fieldId, text) => {
				if (this.#isEnded(session, 'updateText')) return

				const field = this.#fields.get(fieldId)
				if (field?.type !== 'static-text') {
					this.#logger.warn(`updateText: "${fieldId}" is not a static-text field`)
					return
				}

				session.pendingText.set(fieldId, String(text))
				this.#scheduleFlush(session)
			},
			onButtonPress: (fieldId, handler) => {
				const noop = (): void => {}
				if (this.#isEnded(session, 'onButtonPress')) return noop

				const field = this.#fields.get(fieldId)
				if (field?.type !== 'button') {
					this.#logger.warn(`onButtonPress: "${fieldId}" is not a button field`)
					return noop
				}
				if (typeof handler !== 'function') {
					this.#logger.warn(`onButtonPress: the handler for "${fieldId}" is not a function`)
					return noop
				}

				const registration: ButtonRegistration = { handler }
				session.buttonHandlers.set(fieldId, registration)
				session.buttonsChanged = true
				this.#scheduleFlush(session)

				return () => {
					// A replaced handler must not remove its replacement
					if (session.buttonHandlers.get(fieldId) !== registration) return

					session.buttonHandlers.delete(fieldId)
					session.buttonsChanged = true
					this.#scheduleFlush(session)
				}
			},
		}

		try {
			Promise.resolve(this.#handler(ctx)).catch((e) => {
				this.#logger.error(`handleConfigPanel failed: ${e}`)
			})
		} catch (e) {
			this.#logger.error(`handleConfigPanel failed: ${e}`)
		}
	}

	stop(sessionId: number): void {
		if (this.#session?.id !== sessionId) return

		this.#abort()
	}

	/**
	 * A button of the config panel has been pressed. Resolves once the handler has completed
	 * @throws if the session is not running, the button has no handler or a press of it is still running, or the handler fails
	 */
	async pressButton(sessionId: number, fieldId: string): Promise<void> {
		const session = this.#session
		if (session?.id !== sessionId) throw new Error(`Config panel session ${sessionId} is not running`)

		const handler = session.buttonHandlers.get(fieldId)?.handler
		if (!handler) throw new Error(`The button "${fieldId}" has no handler`)
		if (session.runningPresses.has(fieldId)) throw new Error(`The button "${fieldId}" is already running`)

		session.runningPresses.add(fieldId)
		try {
			await handler({ signal: session.controller.signal })
		} finally {
			session.runningPresses.delete(fieldId)
		}
	}

	/** End any running session, as the module is being destroyed */
	destroy(): void {
		this.#abort()
	}

	#abort(): void {
		const session = this.#session
		if (!session) return
		this.#session = null

		if (session.flushTimer) clearTimeout(session.flushTimer)
		session.abortedAt = Date.now()
		session.controller.abort()
	}

	/**
	 * Whether the session has ended, so calls for it must be ignored. A call long after it ended is reported once, as
	 * it suggests the module is still running whatever it started for the session
	 */
	#isEnded(session: ConfigPanelSession, method: string): boolean {
		if (session.abortedAt === null) return false

		const sinceAbort = Date.now() - session.abortedAt
		if (sinceAbort > CONFIG_PANEL_LEAK_THRESHOLD && !session.leakReported) {
			session.leakReported = true
			this.#logger.warn(
				`${method} was called ${Math.round(sinceAbort / 1000)}s after the config panel closed. handleConfigPanel should stop its work when ctx.signal is aborted`,
			)
		}
		return true
	}

	#scheduleFlush(session: ConfigPanelSession): void {
		if (session.flushTimer) return

		session.flushTimer = setTimeout(() => {
			session.flushTimer = null
			if (session.controller.signal.aborted) return

			const update: HostConfigPanelUpdate = {
				sessionId: session.id,
				choices: Object.fromEntries(session.pendingChoices),
				text: Object.fromEntries(session.pendingText),
				buttons: session.buttonsChanged ? Array.from(session.buttonHandlers.keys()) : null,
			}
			session.pendingChoices.clear()
			session.pendingText.clear()
			session.buttonsChanged = false

			this.#send(update)
		}, CONFIG_PANEL_FLUSH_INTERVAL)
	}
}
