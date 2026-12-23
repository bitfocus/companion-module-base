import PQueue from 'p-queue'
import {
	createModuleLogger,
	type CompanionHTTPRequest,
	type CompanionHTTPResponse,
	type CompanionOptionValues,
	type CompanionStaticUpgradeScript,
	type CompanionUntrustedCertificate,
	type CompanionVariableDefinition,
	type CompanionVariableValue,
	type InstanceBase,
	type InstanceConstructor,
	type InstanceTypes,
	type JsonValue,
	type SomeCompanionConfigField,
} from '@companion-module/base'
import type { InstanceContext, SharedUdpSocketMessage } from '@companion-module/base/host-api'
import type {
	ActionInstance,
	FeedbackInstance,
	HostVariableDefinition,
	HostVariableValue,
	ModuleHostContext,
	UpgradeActionAndFeedbackInstancesResponse,
	UpgradeActionInstance,
	UpgradeFeedbackInstance,
} from './context.js'
import { ActionManager } from './internal/actions.js'
import { getModuleApiFeatures } from './internal/api-features.js'
import { sanitiseCompositeElementDefinitions } from './internal/composite-elements.js'
import { ConfigPanelSessionRunner } from './internal/config-panel.js'
import { FeedbackManager } from './internal/feedback.js'
import { sanitisePresetDefinitions } from './internal/presets.js'
import { runThroughUpgradeScripts } from './internal/upgrade.js'
import { BANNED_PROPS, filterDuplicateOptionIds, isValidVariableId } from './internal/util.js'

export class InstanceWrapper<TManifest extends InstanceTypes> {
	readonly #logger = createModuleLogger('InstanceWrapper')

	readonly #lifecycleQueue: PQueue = new PQueue({ concurrency: 1 })
	#initialized = false
	#recordingActions = false

	#lastConfig: TManifest['config'] = {}
	#lastSecrets: TManifest['secrets'] = {}

	readonly #variableDefinitions = new Map<string, CompanionVariableDefinition>()

	readonly #variableValues = new Map<string, CompanionVariableValue>()

	readonly #host: ModuleHostContext<TManifest['config'], TManifest['secrets']>
	readonly #actionManager: ActionManager
	readonly #feedbackManager: FeedbackManager

	readonly #instanceContext: InstanceContext<TManifest>
	readonly #instance: InstanceBase<TManifest>

	/** The fields from the module's `ConfigFields` export, or null when the module uses `getConfigFields` */
	readonly #staticConfigFields: SomeCompanionConfigField[] | null
	/** Runs the config panel sessions, when the module has static fields and a handleConfigPanel */
	readonly #configPanel: ConfigPanelSessionRunner | null

	/** The last certificate reported to the host for each `tls-trust` field, as JSON. Missing when none is reported */
	/**
	 * The last report sent for each tls-trust field, as json, or null once cleared. A field with no entry has had its
	 * value changed since, so its next report is always sent, as an earlier one may have crossed the change
	 */
	readonly #reportedCertificates = new Map<string, string | null>()
	/** The value of each tls-trust field Companion last knew of, as json */
	readonly #trustValues = new Map<string, string>()
	#warnedLegacyTlsTrust = false

	constructor(
		id: string,
		host: ModuleHostContext<TManifest['config'], TManifest['secrets']>,
		instanceFactory: InstanceConstructor<TManifest>,
		upgradeScripts: CompanionStaticUpgradeScript<TManifest['config'], TManifest['secrets']>[],
		staticConfigFields: SomeCompanionConfigField[] | null,
		moduleApiVersion: string,
	) {
		this.#host = host
		this.#staticConfigFields = staticConfigFields && this.#sanitiseConfigFields(staticConfigFields)
		// this.#plugin = plugin

		// Modules built against base >=2.2 have variable ids rejected when they don't match the valid pattern.
		// Older modules only get a warning, and the value is still applied, to preserve backwards compatibility.
		const apiFeatures = getModuleApiFeatures(moduleApiVersion)
		const rejectInvalidVariableIds = apiFeatures.rejectInvalidVariableIds

		this.#actionManager = new ActionManager(
			(actions) => this.#host.setActionDefinitions(actions),
			(controlId, variableId, value) => this.#host.setCustomVariable(controlId, variableId, value),
		)
		this.#feedbackManager = new FeedbackManager(
			(feedbacks) => this.#host.setFeedbackDefinitions(feedbacks),
			(values) => this.#host.updateFeedbackValues(values),
			apiFeatures.feedbacks,
		)

		this.#instanceContext = {
			_isInstanceContext: true,
			id,
			label: id, // Temporary
			upgradeScripts,

			saveConfig: (newConfig, newSecrets) => {
				if (newConfig) {
					this.#forgetReportsOfChangedFields(newConfig)
					this.#lastConfig = newConfig
				}
				if (newSecrets) this.#lastSecrets = newSecrets
				this.#host.saveConfig(newConfig, newSecrets)
			},
			reportUntrustedCertificate: (fieldId, certificate) => {
				this.#reportUntrustedCertificate(fieldId, certificate)
			},
			updateStatus: (status, message) => {
				this.#host.setStatus(status, message)
			},
			oscSend: (host, port, path, args) => {
				this.#host.sendOSC(host, port, path, args)
			},

			recordAction: (action, uniquenessId) => {
				if (!this.#recordingActions) throw new Error('Not currently recording actions')

				this.#host.recordAction(action, uniquenessId)
			},

			setActionDefinitions: (actions) => {
				this.#actionManager.setActionDefinitions(actions)
			},
			subscribeActions: (actionIds) => {
				this.#actionManager.subscribeActions(actionIds)
			},
			unsubscribeActions: (actionIds) => {
				this.#actionManager.unsubscribeActions(actionIds)
			},

			setFeedbackDefinitions: (feedbacks) => {
				this.#feedbackManager.setFeedbackDefinitions(feedbacks)
			},
			unsubscribeFeedbacks: (feedbackIds) => {
				this.#feedbackManager.unsubscribeFeedbacks(feedbackIds)
			},
			checkFeedbacks: (feedbackTypes) => {
				this.#feedbackManager.checkFeedbacks(feedbackTypes)
			},
			checkAllFeedbacks: () => {
				this.#feedbackManager.checkFeedbacks(null)
			},
			checkFeedbacksById: (feedbackIds) => {
				this.#feedbackManager.checkFeedbacksById(feedbackIds)
			},

			setPresetDefinitions: (structure, presets) => {
				const sanitised = sanitisePresetDefinitions(
					this.#actionManager,
					this.#feedbackManager,
					structure,
					presets,
					apiFeatures.presets,
				)
				this.#host.setPresetDefinitions(sanitised.structure, sanitised.presets)
			},
			setCompositeElementDefinitions: (compositeElements) => {
				const sanitisedElements = sanitiseCompositeElementDefinitions(compositeElements)
				this.#host.setCompositeElementDefinitions(sanitisedElements)
			},

			setVariableDefinitions: (variables) => {
				const hostVariables: HostVariableDefinition[] = []
				const hostValues: HostVariableValue[] = []

				this.#variableDefinitions.clear()

				const definitionsWithReservedIds: string[] = []
				const definitionsWithInvalidIds: string[] = []

				for (const [variableId, definition] of Object.entries(variables)) {
					if (BANNED_PROPS.has(variableId)) {
						definitionsWithReservedIds.push(variableId)
						continue
					}
					if (!isValidVariableId(variableId)) {
						definitionsWithInvalidIds.push(variableId)
						continue
					}
					hostVariables.push({
						id: variableId,
						name: definition.name,
					})

					// Remember the definition locally
					this.#variableDefinitions.set(variableId, definition)
					if (!this.#variableValues.has(variableId)) {
						// Give us a local cached value of something
						this.#variableValues.set(variableId, '')
						hostValues.push({
							id: variableId,
							value: '',
						})
					}
				}

				if (!this.#instance.instanceOptions.disableVariableValidation) {
					const validIds = new Set(this.#variableDefinitions.keys())
					for (const id of this.#variableValues.keys()) {
						if (!validIds.has(id)) {
							// Delete any local cached value
							this.#variableValues.delete(id)
							hostValues.push({
								id: id,
								value: undefined,
							})
						}
					}
				}

				if (definitionsWithReservedIds.length > 0) {
					this.#logger.warn(
						`Ignoring variable definitions with reserved ids: ${definitionsWithReservedIds.sort().join(', ')}`,
					)
				}
				if (definitionsWithInvalidIds.length > 0) {
					this.#logger.warn(
						`Ignoring variable definitions with invalid ids: ${definitionsWithInvalidIds.sort().join(', ')}`,
					)
				}

				this.#host.setVariableDefinitions(hostVariables, hostValues)
			},
			setVariableValues: (values) => {
				const hostValues: HostVariableValue[] = []

				const valuesWithReservedIds: string[] = []
				const valuesWithInvalidIds: string[] = []

				for (const [variableId, value] of Object.entries(values)) {
					if (BANNED_PROPS.has(variableId)) {
						valuesWithReservedIds.push(variableId)
						continue
					}
					if (this.#instance.instanceOptions.disableVariableValidation) {
						if (!this.#variableDefinitions.has(variableId) && !isValidVariableId(variableId)) {
							valuesWithInvalidIds.push(variableId)
							// For modules built against base >=2.2 this is a hard failure and the value is dropped.
							// Older modules only get the warning above, and the value is still applied below.
							if (rejectInvalidVariableIds) continue
						}

						// update the cached value
						if (value === undefined) {
							this.#variableValues.delete(variableId)
						} else {
							this.#variableValues.set(variableId, value)
						}

						hostValues.push({
							id: variableId,
							value: value,
						})
					} else if (this.#variableDefinitions.has(variableId)) {
						// update the cached value
						this.#variableValues.set(variableId, value ?? '')

						hostValues.push({
							id: variableId,
							value: value ?? '',
						})
					} else {
						// tell companion to delete the value
						hostValues.push({
							id: variableId,
							value: undefined,
						})
					}
				}

				if (valuesWithReservedIds.length > 0) {
					this.#logger.warn(`Ignoring variable values with reserved ids: ${valuesWithReservedIds.sort().join(', ')}`)
				}
				if (valuesWithInvalidIds.length > 0) {
					this.#logger.warn(
						rejectInvalidVariableIds
							? `Ignoring variable values with invalid ids: ${valuesWithInvalidIds.sort().join(', ')}`
							: `Setting variable values with invalid ids, this will be rejected in a future version: ${valuesWithInvalidIds.sort().join(', ')}`,
					)
				}

				this.#host.setVariableValues(hostValues)
			},
			getVariableValue: (variableId) => {
				// Loose type, because we can't easily do the correct type lookup
				return this.#variableValues.get(variableId) as any
			},

			sharedUdpSocketHandlers: new Map(),
			sharedUdpSocketJoin: async (msg) => {
				return this.#host.sharedUdpSocketJoin(msg)
			},
			sharedUdpSocketLeave: async (msg) => {
				return this.#host.sharedUdpSocketLeave(msg)
			},
			sharedUdpSocketSend: async (msg) => {
				return this.#host.sharedUdpSocketSend(msg)
			},
		}
		this.#instance = new instanceFactory(this.#instanceContext)

		if (this.#staticConfigFields && typeof this.#instance.getConfigFields === 'function') {
			this.#logger.warn(`The module exports ConfigFields and implements getConfigFields. getConfigFields is ignored`)
		}
		if (!this.#staticConfigFields && typeof this.#instance.handleConfigPanel === 'function') {
			this.#logger.warn(
				`The module implements handleConfigPanel but does not export ConfigFields. handleConfigPanel is ignored`,
			)
		}

		const instance = this.#instance
		this.#configPanel =
			this.#staticConfigFields && typeof instance.handleConfigPanel === 'function'
				? new ConfigPanelSessionRunner(
						this.#staticConfigFields,
						(ctx): void | Promise<void> => instance.handleConfigPanel?.(ctx),
						(update) => this.#host.updateConfigPanel(update),
					)
				: null

		if (this.#staticConfigFields && !this.#configPanel) {
			const dynamicIds = this.#staticConfigFields.filter(hasDynamicChoices).map((field) => field.id)
			if (dynamicIds.length > 0) {
				// Nothing would ever provide their choices, so show the declared ones instead
				this.#logger.warn(
					`The config fields ${dynamicIds.join(', ')} have dynamicChoices, but the module does not implement handleConfigPanel. dynamicChoices is ignored`,
				)
				this.#staticConfigFields = this.#staticConfigFields.map(withoutDynamicChoices)
			}

			const buttonIds = this.#staticConfigFields.filter(isButton).map((field) => field.id)
			if (buttonIds.length > 0) {
				// Nothing could ever handle a press
				this.#logger.warn(
					`The config fields ${buttonIds.join(', ')} are buttons, but the module does not implement handleConfigPanel. They are ignored`,
				)
				this.#staticConfigFields = this.#staticConfigFields.filter((field) => !isButton(field))
			}
		}
	}

	async init(msg: InitMessage): Promise<InitResponseMessage> {
		const res = await this.#lifecycleQueue.add(async () => {
			if (this.#initialized) throw new Error('Already initialized')
			process.title = msg.label

			this.#lastConfig = msg.config as any
			this.#lastSecrets = msg.secrets as any
			this.#instanceContext.label = msg.label
			// The config may have changed since an earlier init, so send each report again
			this.#reportedCertificates.clear()

			// Create initial config object
			if (msg.isFirstInit) {
				const newConfig: any = {}
				const newSecrets: any = {}
				const fields = this.#getConfigFields()
				for (const field of fields) {
					if (field.type === 'tls-trust') {
						newConfig[field.id] = { mode: 'verify' }
					} else if ('default' in field) {
						if (field.type.startsWith('secret')) {
							// Cloned, so the module changing its config can't change the cached fields
							newSecrets[field.id] = structuredClone(field.default)
						} else {
							newConfig[field.id] = structuredClone(field.default)
						}
					}
				}
				this.#lastConfig = newConfig
				this.#lastSecrets = newSecrets
				this.#host.saveConfig(this.#lastConfig, this.#lastSecrets)

				// this is new, so there is no point attempting to run any upgrade scripts
				msg.lastUpgradeIndex = this.#instanceContext.upgradeScripts.length - 1
			}

			/**
			 * Making this handle actions/feedbacks is hard now due to the structure of options, so instead we just upgrade the config, and the actions/feedbacks will be handled in their own calls soon after this
			 */
			const { updatedConfig, updatedSecrets } = runThroughUpgradeScripts(
				[],
				[],
				msg.lastUpgradeIndex,
				this.#instanceContext.upgradeScripts,
				this.#lastConfig,
				this.#lastSecrets,
				false,
			)
			this.#lastConfig = (updatedConfig ?? this.#lastConfig) as any
			this.#lastSecrets = (updatedSecrets ?? this.#lastSecrets) as any

			// Now we can initialise the module
			try {
				this.#forgetReportsOfChangedFields(this.#lastConfig)
				await this.#instance.init(this.#lastConfig, !!msg.isFirstInit, this.#lastSecrets)

				this.#initialized = true
			} catch (e) {
				console.trace(`Init failed: ${e}`)
				throw e
			}

			return {
				hasHttpHandler: typeof this.#instance.handleHttpRequest === 'function',
				hasRecordActionsHandler: typeof this.#instance.handleStartStopRecordActions === 'function',
				newUpgradeIndex: this.#instanceContext.upgradeScripts.length - 1,
				disableNewConfigLayout: this.#instance.instanceOptions.disableNewConfigLayout,
				staticConfigFields: this.#staticConfigFields,
				hasConfigPanelHandler: !!this.#configPanel,
				updatedConfig: this.#lastConfig,
				updatedSecrets: this.#lastSecrets,
			}
		})

		if (!res) throw new Error('Failed to initialize')
		return res
	}

	async destroy(): Promise<void> {
		await this.#lifecycleQueue.add(async () => {
			if (!this.#initialized) throw new Error('Not initialized')

			this.#configPanel?.destroy()

			await this.#instance.destroy()

			this.#initialized = false
		})
	}

	async configUpdateAndLabel(label: string, config: TManifest['config'], secrets: TManifest['secrets']): Promise<void> {
		await this.#lifecycleQueue.add(async () => {
			if (!this.#initialized) throw new Error('Not initialized')

			process.title = label

			this.#forgetReportsOfChangedFields(config)
			this.#instanceContext.label = label
			this.#lastConfig = config
			this.#lastSecrets = secrets

			await this.#instance.configUpdated(this.#lastConfig, this.#lastSecrets)
		})
	}
	/**
	 * @deprecated use executeActionWithSignal instead, which allows passing an AbortSignal to the action callback, so that it can be cancelled if needed
	 */
	async executeAction(action: ActionInstance, surfaceId: string | undefined): Promise<ExecuteActionResult> {
		// Create a constant signal that will never abort
		const signal = new AbortController().signal

		return this.#actionManager.handleExecuteAction(action, surfaceId, signal)
	}
	async executeActionWithSignal(
		action: ActionInstance,
		surfaceId: string | undefined,
		signal: AbortSignal,
	): Promise<ExecuteActionResult> {
		return this.#actionManager.handleExecuteAction(action, surfaceId, signal)
	}

	async updateFeedbacks(feedbacks: Record<string, FeedbackInstance | null | undefined>): Promise<void> {
		this.#feedbackManager.handleUpdateFeedbacks(feedbacks)
	}
	async updateActions(actions: Record<string, ActionInstance | null | undefined>): Promise<void> {
		this.#actionManager.handleUpdateActions(actions)
	}
	async upgradeActionsAndFeedbacks(
		defaultUpgradeIndex: number | null,
		actions: UpgradeActionInstance[],
		feedbacks: UpgradeFeedbackInstance[],
	): Promise<UpgradeActionAndFeedbackInstancesResponse> {
		return runThroughUpgradeScripts(
			actions,
			feedbacks,
			defaultUpgradeIndex,
			this.#instanceContext.upgradeScripts,
			this.#lastConfig,
			this.#lastSecrets,
			true,
		)
	}

	async getConfigFields(): Promise<SomeCompanionConfigField[]> {
		return this.#getConfigFields()
	}

	#getConfigFields(): SomeCompanionConfigField[] {
		if (this.#staticConfigFields) return this.#staticConfigFields

		const rawFields = this.#instance.getConfigFields?.() ?? []

		if (!this.#warnedLegacyTlsTrust && rawFields.some(isTlsTrust)) {
			this.#warnedLegacyTlsTrust = true
			this.#logger.warn(`tls-trust config fields are only supported in the ConfigFields export. They are ignored`)
		}

		// dynamicChoices and buttons need a config panel session, which these modules don't get
		return this.#sanitiseConfigFields(rawFields)
			.filter((field) => !isButton(field) && !isTlsTrust(field))
			.map(withoutDynamicChoices)
	}

	/**
	 * Companion forgets the report of a field whose value changed, whoever changed it, so a repeat of it must be sent
	 * again
	 */
	#forgetReportsOfChangedFields(config: TManifest['config']): void {
		for (const field of this.#staticConfigFields ?? []) {
			if (!isTlsTrust(field)) continue

			// Compared as json, as the module may have changed the config object Companion's value was in
			const json = JSON.stringify(config[field.id])
			if (json !== this.#trustValues.get(field.id)) this.#reportedCertificates.delete(field.id)
			this.#trustValues.set(field.id, json)
		}
	}

	#reportUntrustedCertificate(fieldId: string, certificate: CompanionUntrustedCertificate | null): void {
		if (!this.#staticConfigFields?.some((field) => isTlsTrust(field) && field.id === fieldId)) {
			this.#logger.warn(`Ignoring a certificate report for "${fieldId}", which is not a tls-trust config field`)
			return
		}

		// Modules retry connecting often, so only tell the host about changes
		const json = certificate ? JSON.stringify(certificate) : null
		if (this.#reportedCertificates.has(fieldId) && this.#reportedCertificates.get(fieldId) === json) return

		// Remembered once sent, so a report which failed is sent again
		this.#host.reportUntrustedCertificate(fieldId, certificate && structuredClone(certificate))
		this.#reportedCertificates.set(fieldId, json)
	}

	#sanitiseConfigFields(rawFields: SomeCompanionConfigField[]): SomeCompanionConfigField[] {
		// Remove any fields which reuse the same id, keeping only the first usage of each
		const { options: fields, duplicateIds } = filterDuplicateOptionIds(rawFields)
		if (duplicateIds.length > 0) {
			this.#logger.warn(
				`The config fields reuse the same id. Each field id must be unique, or they will overwrite each other. The ids: ${duplicateIds
					.sort()
					.join(', ')}`,
			)
		}

		return fields
	}

	/**
	 * A config panel of the connection has opened, while none were open.
	 * There is only ever one session at a time; the host stops it before starting another.
	 */
	async startConfigPanel(sessionId: number): Promise<void> {
		if (!this.#initialized) throw new Error('Not initialized')
		if (!this.#configPanel) throw new Error('handleConfigPanel is not supported')

		this.#configPanel.start(sessionId)
	}
	/** The last config panel of the connection has closed */
	async stopConfigPanel(sessionId: number): Promise<void> {
		this.#configPanel?.stop(sessionId)
	}

	/**
	 * A button of a config panel has been pressed. Resolves once the module has handled the press
	 * @throws if the press can't be handled, or the handler of the module fails
	 */
	async pressConfigPanelButton(sessionId: number, fieldId: string): Promise<void> {
		if (!this.#configPanel) throw new Error('handleConfigPanel is not supported')

		await this.#configPanel.pressButton(sessionId, fieldId)
	}

	async httpRequest(request: CompanionHTTPRequest): Promise<CompanionHTTPResponse> {
		if (!this.#instance.handleHttpRequest) throw new Error(`handleHttpRequest is not supported!`)

		const res = await this.#instance.handleHttpRequest(request)

		return res
	}
	/**
	 * @deprecated use learnActionWithSignal instead, which allows passing an AbortSignal to the learn function, so that it can be cancelled if needed
	 */
	async learnAction(action: ActionInstance): Promise<{ options: CompanionOptionValues | undefined }> {
		// Create a constant signal that will never abort
		const signal = new AbortController().signal

		return this.#actionManager.handleLearnAction(action, signal)
	}
	async learnActionWithSignal(
		action: ActionInstance,
		signal: AbortSignal,
	): Promise<{ options: CompanionOptionValues | undefined }> {
		return this.#actionManager.handleLearnAction(action, signal)
	}
	/**
	 * @deprecated use learnFeedbackWithSignal instead, which allows passing an AbortSignal to the learn function, so that it can be cancelled if needed
	 */
	async learnFeedback(feedback: FeedbackInstance): Promise<{ options: CompanionOptionValues | undefined }> {
		// Create a constant signal that will never abort
		const signal = new AbortController().signal

		return this.#feedbackManager.handleLearnFeedback(feedback, signal)
	}
	async learnFeedbackWithSignal(
		feedback: FeedbackInstance,
		signal: AbortSignal,
	): Promise<{ options: CompanionOptionValues | undefined }> {
		return this.#feedbackManager.handleLearnFeedback(feedback, signal)
	}
	async startStopRecordActions(recording: boolean): Promise<void> {
		if (!recording) {
			if (!this.#recordingActions) {
				// Already stopped
				return
			}
		} else {
			if (this.#recordingActions) {
				// Already running
				return
			}
		}

		if (!this.#instance.handleStartStopRecordActions) {
			this.#recordingActions = false
			throw new Error('Recording actions is not supported by this module!')
		}

		this.#recordingActions = recording

		this.#instance.handleStartStopRecordActions(this.#recordingActions)
	}

	async sharedUdpSocketMessage(msg: SharedUdpSocketMessage): Promise<void> {
		for (const socket of this.#instanceContext.sharedUdpSocketHandlers.values()) {
			if (socket.handleId === msg.handleId) {
				socket.receiveSocketMessage(msg)
			}
		}
	}
	async sharedUdpSocketError(msg: SharedUdpSocketError): Promise<void> {
		for (const socket of this.#instanceContext.sharedUdpSocketHandlers.values()) {
			if (socket.handleId === msg.handleId) {
				const error = new Error(msg.errorMessage)
				error.stack = msg.errorStack
				socket.receiveSocketError(error)
			}
		}
	}
}

function hasDynamicChoices(field: SomeCompanionConfigField): boolean {
	return (field.type === 'dropdown' || field.type === 'multidropdown') && !!field.dynamicChoices
}

function isButton(field: SomeCompanionConfigField): boolean {
	return field.type === 'button'
}

function isTlsTrust(field: SomeCompanionConfigField): boolean {
	return field.type === 'tls-trust'
}

function withoutDynamicChoices(field: SomeCompanionConfigField): SomeCompanionConfigField {
	if ((field.type === 'dropdown' || field.type === 'multidropdown') && field.dynamicChoices !== undefined) {
		const { dynamicChoices: _dynamicChoices, ...rest } = field
		return rest
	}
	return field
}

export interface InitMessage {
	label: string
	isFirstInit: boolean
	config: unknown
	secrets: unknown

	lastUpgradeIndex: number
}
export interface InitResponseMessage {
	hasHttpHandler: boolean
	hasRecordActionsHandler: boolean
	newUpgradeIndex: number
	disableNewConfigLayout: boolean
	/** The fields from the module's `ConfigFields` export, or null when the module uses `getConfigFields` */
	staticConfigFields: SomeCompanionConfigField[] | null
	/** Whether the module runs config panel sessions, with handleConfigPanel */
	hasConfigPanelHandler: boolean

	updatedConfig: unknown | undefined
	updatedSecrets: unknown | undefined
}

export interface ExecuteActionSuccess {
	success: true
	/**
	 * The result returned by the callback, or `undefined` if the callback
	 * doesn't return a result.
	 */
	result: JsonValue | undefined
}
export interface ExecuteActionFailure {
	success: false
	/** A reason for the failure */
	errorMessage: string
}
export type ExecuteActionResult = ExecuteActionSuccess | ExecuteActionFailure

export interface SharedUdpSocketError {
	handleId: string
	portNumber: number

	errorMessage: string
	errorStack: string | undefined
}
