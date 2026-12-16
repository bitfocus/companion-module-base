import PQueue from 'p-queue'
import {
	createModuleLogger,
	type CompanionHTTPRequest,
	type CompanionHTTPResponse,
	type CompanionOptionValues,
	type CompanionStaticUpgradeScript,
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
	ModuleHostContext,
	UpgradeActionAndFeedbackInstancesResponse,
	UpgradeActionInstance,
	UpgradeFeedbackInstance,
} from './context.js'
import { ActionManager } from './internal/actions.js'
import { getModuleApiFeatures } from './internal/api-features.js'
import { CompositeElementManager } from './internal/composite-elements.js'
import { FeedbackManager } from './internal/feedback.js'
import { PresetManager } from './internal/presets.js'
import { runThroughUpgradeScripts } from './internal/upgrade.js'
import { filterDuplicateOptionIds } from './internal/util.js'
import { VariableManager } from './internal/variables.js'

export class InstanceWrapper<TManifest extends InstanceTypes> {
	readonly #logger = createModuleLogger('InstanceWrapper')

	readonly #lifecycleQueue: PQueue = new PQueue({ concurrency: 1 })
	#initialized = false
	#recordingActions = false

	#lastConfig: TManifest['config'] = {}
	#lastSecrets: TManifest['secrets'] = {}

	readonly #host: ModuleHostContext<TManifest['config'], TManifest['secrets']>
	readonly #actionManager: ActionManager
	readonly #feedbackManager: FeedbackManager
	readonly #variableManager: VariableManager
	readonly #compositeElementManager: CompositeElementManager
	readonly #presetManager: PresetManager
	/** All of the managers of definitions, in the order their pending changes should be flushed */
	readonly #definitionManagers: ReadonlyArray<{ flushDefinitions(): void }>

	readonly #instanceContext: InstanceContext<TManifest>
	readonly #instance: InstanceBase<TManifest>

	constructor(
		id: string,
		host: ModuleHostContext<TManifest['config'], TManifest['secrets']>,
		instanceFactory: InstanceConstructor<TManifest>,
		upgradeScripts: CompanionStaticUpgradeScript<TManifest['config'], TManifest['secrets']>[],
		moduleApiVersion: string,
	) {
		this.#host = host
		// this.#plugin = plugin

		const apiFeatures = getModuleApiFeatures(moduleApiVersion)

		this.#actionManager = new ActionManager(
			(actions) => this.#host.setActionDefinitions(actions),
			(controlId, variableId, value) => {
				this.#flushDefinitions()
				this.#host.setCustomVariable(controlId, variableId, value)
			},
			this.#host.updateActionDefinitions
				? (changed, removedIds) => this.#host.updateActionDefinitions!(changed, removedIds)
				: undefined,
		)
		this.#feedbackManager = new FeedbackManager(
			(feedbacks) => this.#host.setFeedbackDefinitions(feedbacks),
			(values) => {
				this.#flushDefinitions()
				this.#host.updateFeedbackValues(values)
			},
			apiFeatures.feedbacks,
			this.#host.updateFeedbackDefinitions
				? (changed, removedIds) => this.#host.updateFeedbackDefinitions!(changed, removedIds)
				: undefined,
		)
		this.#compositeElementManager = new CompositeElementManager(
			(compositeElements) => this.#host.setCompositeElementDefinitions(compositeElements),
			this.#host.updateCompositeElementDefinitions
				? (changed, removedIds) => this.#host.updateCompositeElementDefinitions!(changed, removedIds)
				: undefined,
		)
		this.#variableManager = new VariableManager(
			(definitions, values) => this.#host.setVariableDefinitions(definitions, values),
			this.#host.updateVariableDefinitions
				? (changed, removedIds, values) => this.#host.updateVariableDefinitions!(changed, removedIds, values)
				: undefined,
			(values) => {
				// Ensure any new definitions (and their initial values) reach the host first
				this.#flushDefinitions()
				this.#host.setVariableValues(values)
			},
			// Modules built against base >=2.2 have variable ids rejected when they don't match the valid pattern.
			// Older modules only get a warning, and the value is still applied, to preserve backwards compatibility.
			apiFeatures.rejectInvalidVariableIds,
			() => !!this.#instance.instanceOptions.disableVariableValidation,
		)
		this.#presetManager = new PresetManager(
			this.#actionManager,
			this.#feedbackManager,
			apiFeatures.presets,
			() => {
				// Presets reference these, so they must reach the host first
				this.#actionManager.flushDefinitions()
				this.#feedbackManager.flushDefinitions()
				this.#compositeElementManager.flushDefinitions()
			},
			(structure, presets) => this.#host.setPresetDefinitions(structure, presets),
			this.#host.updatePresetDefinitions
				? (structure, changed, removedIds) => this.#host.updatePresetDefinitions!(structure, changed, removedIds)
				: undefined,
		)
		this.#definitionManagers = [
			this.#actionManager,
			this.#feedbackManager,
			this.#compositeElementManager,
			this.#variableManager,
			this.#presetManager,
		]

		this.#instanceContext = {
			_isInstanceContext: true,
			id,
			label: id, // Temporary
			upgradeScripts,

			saveConfig: (newConfig, newSecrets) => {
				if (newConfig) this.#lastConfig = newConfig
				if (newSecrets) this.#lastSecrets = newSecrets
				this.#host.saveConfig(newConfig, newSecrets)
			},
			updateStatus: (status, message) => {
				this.#host.setStatus(status, message)
			},
			oscSend: (host, port, path, args) => {
				this.#host.sendOSC(host, port, path, args)
			},

			recordAction: (action, uniquenessId) => {
				if (!this.#recordingActions) throw new Error('Not currently recording actions')

				this.#flushDefinitions()
				this.#host.recordAction(action, uniquenessId)
			},

			setActionDefinitions: (actions) => {
				this.#actionManager.updateActionDefinitions(actions, true)
			},
			updateActionDefinitions: (actions, replaceAll) => {
				this.#actionManager.updateActionDefinitions(actions, replaceAll)
			},
			subscribeActions: (actionIds) => {
				this.#actionManager.subscribeActions(actionIds)
			},
			unsubscribeActions: (actionIds) => {
				this.#actionManager.unsubscribeActions(actionIds)
			},

			setFeedbackDefinitions: (feedbacks) => {
				this.#feedbackManager.updateFeedbackDefinitions(feedbacks, true)
			},
			updateFeedbackDefinitions: (feedbacks, replaceAll) => {
				this.#feedbackManager.updateFeedbackDefinitions(feedbacks, replaceAll)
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
				this.#presetManager.updateDefinitions(structure, presets, true)
			},
			updatePresetDefinitions: (structure, presets, replaceAll) => {
				this.#presetManager.updateDefinitions(structure, presets, replaceAll)
			},
			setCompositeElementDefinitions: (compositeElements) => {
				this.#compositeElementManager.updateDefinitions(compositeElements, true)
			},
			updateCompositeElementDefinitions: (compositeElements, replaceAll) => {
				this.#compositeElementManager.updateDefinitions(compositeElements, replaceAll)
			},

			setVariableDefinitions: (variables) => {
				this.#variableManager.updateVariableDefinitions(variables, true)
			},
			updateVariableDefinitions: (variables, replaceAll) => {
				this.#variableManager.updateVariableDefinitions(variables, replaceAll)
			},
			setVariableValues: (values) => {
				this.#variableManager.setVariableValues(values)
			},
			getVariableValue: (variableId) => {
				// Loose type, because we can't easily do the correct type lookup
				return this.#variableManager.getVariableValue(variableId) as any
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
	}

	/**
	 * Send any pending definition changes to the host immediately.
	 * This must be called before sending anything to the host which could depend on the definitions
	 */
	#flushDefinitions(): void {
		for (const manager of this.#definitionManagers) {
			manager.flushDefinitions()
		}
	}

	async init(msg: InitMessage): Promise<InitResponseMessage> {
		const res = await this.#lifecycleQueue.add(async () => {
			if (this.#initialized) throw new Error('Already initialized')
			process.title = msg.label

			this.#lastConfig = msg.config as any
			this.#lastSecrets = msg.secrets as any
			this.#instanceContext.label = msg.label

			// Create initial config object
			if (msg.isFirstInit) {
				const newConfig: any = {}
				const newSecrets: any = {}
				const fields = this.#getConfigFields()
				for (const field of fields) {
					if ('default' in field) {
						if (field.type.startsWith('secret')) {
							newSecrets[field.id] = field.default
						} else {
							newConfig[field.id] = field.default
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
				await this.#instance.init(this.#lastConfig, !!msg.isFirstInit, this.#lastSecrets)

				this.#initialized = true
			} catch (e) {
				console.trace(`Init failed: ${e}`)
				throw e
			} finally {
				// Ensure any definitions set during init reach the host before the init response
				this.#flushDefinitions()
			}

			return {
				hasHttpHandler: typeof this.#instance.handleHttpRequest === 'function',
				hasRecordActionsHandler: typeof this.#instance.handleStartStopRecordActions === 'function',
				newUpgradeIndex: this.#instanceContext.upgradeScripts.length - 1,
				disableNewConfigLayout: this.#instance.instanceOptions.disableNewConfigLayout,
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

			try {
				await this.#instance.destroy()
			} finally {
				// Ensure any definitions changed during destroy reach the host before the destroy response
				this.#flushDefinitions()
			}

			this.#initialized = false
		})
	}

	async configUpdateAndLabel(label: string, config: TManifest['config'], secrets: TManifest['secrets']): Promise<void> {
		await this.#lifecycleQueue.add(async () => {
			if (!this.#initialized) throw new Error('Not initialized')

			process.title = label

			this.#instanceContext.label = label
			this.#lastConfig = config
			this.#lastSecrets = secrets

			await this.#instance.configUpdated(this.#lastConfig, this.#lastSecrets)

			this.#flushDefinitions()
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
		const rawFields = this.#instance.getConfigFields()

		// Remove any fields which reuse the same id, keeping only the first usage of each
		const { options: fields, duplicateIds } = filterDuplicateOptionIds(rawFields ?? [])
		if (duplicateIds.length > 0) {
			this.#logger.warn(
				`The config fields reuse the same id. Each field id must be unique, or they will overwrite each other. The ids: ${duplicateIds
					.sort()
					.join(', ')}`,
			)
		}

		return fields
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
