import { z } from 'zod'
import {
	createModuleLogger,
	type CompanionPresetDefinition,
	type CompanionPresetDefinitions,
	type CompanionPresetGroupTemplate,
	type CompanionPresetLocalVariableInputField,
	type CompanionPresetSection,
	type CompanionSomePresetDefinition,
	type JsonValue,
} from '@companion-module/base'
import { elementSchema } from '../schema/elements.js'
import { presetLocalVariableInputFieldSchema } from '../schema/options.js'
import type { ActionManager } from './actions.js'
import { DefinitionsBatcher } from './definitions-batcher.js'
import type { FeedbackManager } from './feedback.js'
import { BANNED_PROPS } from './util.js'

const logger = createModuleLogger('PresetDefinitionsManager')

/** Whether a value can be shown and edited by the input field of a preset local variable */
function isValueValidForInput(input: CompanionPresetLocalVariableInputField, value: JsonValue | undefined): boolean {
	switch (input.type) {
		case 'textinput':
			return typeof value === 'string'
		case 'number':
			return typeof value === 'number' && value >= input.min && value <= input.max
		case 'checkbox':
			return typeof value === 'boolean'
		case 'colorpicker':
			return typeof value === 'string' || typeof value === 'number'
		case 'dropdown':
			return input.choices.some((c) => c.id === value) || (!!input.allowCustom && typeof value === 'string')
		case 'multidropdown':
			return Array.isArray(value) && value.every((v) => input.choices.some((c) => c.id === v))
		default:
			return false
	}
}

/** Guard against pathological nesting when recursing into building-block child groups */
const MAX_PRESET_NESTING_DEPTH = 10

/** Whether an action/feedback id references one of Companion's built-in internal definitions */
function isInternalId(id: unknown): id is string {
	return typeof id === 'string' && id.startsWith('internal:')
}

/**
 * The shape of a preset entry (an action/feedback/condition, or a numbered delay-group) as the sanitiser
 * inspects it. Preset data is untrusted at runtime so the values stay loose and are checked, but naming
 * the fields here means a typo in a property we read (eg `feedbckId`) is a compile error, mirroring the
 * real preset entry types in `@companion-module/base`.
 */
interface PresetEntryView {
	actionId?: unknown
	feedbackId?: unknown
	options?: unknown
	children?: unknown
	/** Present on the object form of a numbered delay-group (`CompanionPresetActionsWithOptions`) */
	actions?: unknown
	/** Where to store the result of an action */
	storeResult?: unknown
}

/** Collect all element IDs declared in a layered elements tree, recursing into group children */
function collectElementIds(elements: unknown[]): Set<string> {
	const ids = new Set<string>()
	for (const el of elements) {
		if (el && typeof el === 'object') {
			const elem = el as Record<string, unknown>
			if (typeof elem.id === 'string') ids.add(elem.id)
			if (Array.isArray(elem.children)) {
				for (const id of collectElementIds(elem.children)) ids.add(id)
			}
		}
	}
	return ids
}

/** The behaviours of preset sanitising which depend on the module's api version */
export interface PresetApiFeatures {
	/** Preset actions may use `storeResult` */
	actionStoreResult: boolean
	/** Presets may use `expression` local variables */
	expressionLocalVariables: boolean
	/** Simple local variables may define an `input` */
	localVariableInputs: boolean
	/** The internal action/feedback ids which presets are allowed to reference */
	internalIds: ReadonlySet<string>
}

/**
 * Validate and sanitise a complete set of preset definitions, and their structure
 */
export function sanitisePresetDefinitions(
	actionsManager: ActionManager,
	feedbacksManager: FeedbackManager,
	structure: CompanionPresetSection<any>[],
	presets: CompanionPresetDefinitions<any>,
	apiFeatures: PresetApiFeatures,
): {
	structure: CompanionPresetSection<any>[]
	presets: CompanionPresetDefinitions<any>
} {
	const sanitisedPresets = sanitisePresetBodies(actionsManager, feedbacksManager, presets, apiFeatures)

	const presetIds = new Set<string>()
	for (const [id, preset] of Object.entries(presets)) {
		if (preset) presetIds.add(id)
	}

	return {
		structure: checkPresetStructure(structure, presetIds, sanitisedPresets, apiFeatures),
		presets: sanitisedPresets,
	}
}

/**
 * Validate and sanitise some preset definitions, independently of the structure.
 * Any presets which fail validation are omitted from the result
 */
export function sanitisePresetBodies(
	actionsManager: ActionManager,
	feedbacksManager: FeedbackManager,
	presets: Partial<CompanionPresetDefinitions<any>>,
	apiFeatures: PresetApiFeatures,
): CompanionPresetDefinitions<any> {
	const result: {
		presets: CompanionPresetDefinitions<any>
	} = {
		presets: {},
	}

	const validActionIds = new Set(actionsManager.getDefinitionIds())
	const validFeedbackIds = new Set(feedbacksManager.getDefinitionIds())

	/**
	 * Drop any `expression` local variables which are malformed, or which the module is too old to use.
	 * Also strips any malformed or disallowed `input` from simple local variables.
	 * Returns the new localVariables array, and whether anything was dropped.
	 */
	function dropDisallowedLocalVariables(preset: CompanionPresetDefinition<any>): {
		localVariables: typeof preset.localVariables
		dropped: boolean
		droppedInput: boolean
		invalidStartupValues: string[]
	} {
		if (!Array.isArray(preset.localVariables))
			return { localVariables: preset.localVariables, dropped: false, droppedInput: false, invalidStartupValues: [] }

		let dropped = false
		let droppedInput = false
		const invalidStartupValues: string[] = []
		const localVariables: NonNullable<typeof preset.localVariables> = []
		for (const localVariable of preset.localVariables) {
			if (localVariable?.variableType === 'expression') {
				if (apiFeatures.expressionLocalVariables && typeof localVariable.expression === 'string') {
					localVariables.push(localVariable)
				} else {
					dropped = true
				}
			} else if (localVariable?.variableType === 'simple' && localVariable.input !== undefined) {
				const parsedInput = apiFeatures.localVariableInputs
					? presetLocalVariableInputFieldSchema.safeParse(localVariable.input)
					: undefined
				if (parsedInput?.success) {
					localVariables.push({ ...localVariable, input: parsedInput.data })
					if (!isValueValidForInput(parsedInput.data, localVariable.startupValue)) {
						invalidStartupValues.push(localVariable.variableName)
					}
				} else {
					droppedInput = true
					const { input: _input, ...rest } = localVariable
					localVariables.push(rest)
				}
			} else {
				localVariables.push(localVariable)
			}
		}
		return { localVariables, dropped, droppedInput, invalidStartupValues }
	}

	/**
	 * Whether an action's `storeResult` is usable: it must target a simple local variable declared on the
	 * preset, and the action must be one of the module's own actions which returns a result.
	 */
	function isStoreResultValid(actionId: unknown, storeResult: unknown, localVariableNames: Set<string>): boolean {
		if (!apiFeatures.actionStoreResult) return false
		if (!storeResult || typeof storeResult !== 'object') return false
		const target = storeResult as Record<string, unknown>
		if (target.type !== 'local-variable') return false
		if (typeof target.variableName !== 'string' || !localVariableNames.has(target.variableName)) return false

		if (typeof actionId !== 'string' || isInternalId(actionId)) return false
		return !!actionsManager.getDefinition(actionId)?.hasResult
	}

	/**
	 * Drop any `internal:*` action/feedback entries the module is not allowed to use (unknown ids, or
	 * ids the module is too old for). Allowed internal entries and all module-own entries are kept as-is,
	 * recursing into the child groups of building-block entries.
	 * Any invalid `storeResult` is also removed from the actions.
	 * Returns new feedbacks/steps arrays, and whether anything was dropped.
	 */
	function dropDisallowedEntries(preset: CompanionPresetDefinition<any>): {
		feedbacks: typeof preset.feedbacks
		steps: typeof preset.steps
		droppedInternal: boolean
		droppedStoreResult: boolean
	} {
		let droppedInternal = false
		let droppedStoreResult = false
		const keep = (id: unknown): boolean => {
			if (!isInternalId(id)) return true
			if (apiFeatures.internalIds.has(id)) return true
			droppedInternal = true
			return false
		}

		const localVariableNames = new Set<string>()
		if (Array.isArray(preset.localVariables)) {
			for (const localVariable of preset.localVariables) {
				// Only simple variables can be written to, the others are driven by something else
				if (localVariable?.variableType === 'simple' && typeof localVariable.variableName === 'string') {
					localVariableNames.add(localVariable.variableName)
				}
			}
		}

		/** Remove the `storeResult` from an entry, if it is not valid */
		const sanitiseStoreResult = <T extends PresetEntryView>(entry: T): T => {
			if (!entry || entry.storeResult === undefined) return entry
			if (isStoreResultValid(entry.actionId, entry.storeResult, localVariableNames)) return entry

			droppedStoreResult = true
			const { storeResult: _storeResult, ...rest } = entry
			return rest as T
		}

		/**
		 * Recursively filter an array of action/feedback/condition entries: drop disallowed internal
		 * entries, and filter the child groups of any building-block entry that remains.
		 */
		const filterEntries = <T extends PresetEntryView>(entries: T[], depth: number): T[] => {
			if (!Array.isArray(entries)) return entries
			if (depth > MAX_PRESET_NESTING_DEPTH) return entries
			const out: T[] = []
			for (const rawEntry of entries) {
				if (!keep(rawEntry?.actionId ?? rawEntry?.feedbackId)) continue
				const entry = sanitiseStoreResult(rawEntry)
				if (entry && entry.children && typeof entry.children === 'object') {
					const children: Record<string, unknown> = {}
					for (const [groupId, childEntries] of Object.entries(entry.children)) {
						children[groupId] = filterEntries(childEntries, depth + 1)
					}
					out.push({ ...entry, children })
				} else {
					out.push(entry)
				}
			}
			return out
		}

		// `feedbacks` is `preset.feedbacks` with disallowed internal entries dropped. `filterEntries` is
		// generic over the entry type and only removes or recurses into entries — never changing an entry's
		// kind — so it returns `preset.feedbacks`'s own type directly, no cast needed.
		const feedbacks = filterEntries(preset.feedbacks, 0)

		// `steps` is `preset.steps` rebuilt with each action-set (`down`/`up`/...) and numbered delay-group
		// filtered the same way. Unlike `feedbacks`, the step object is rebuilt as a loose record rather than
		// threaded through `filterEntries`, so the cast back to the source type is needed here — tied to the
		// `preset.steps` it reconstructs.
		const steps = (Array.isArray(preset.steps)
			? preset.steps.map((step) => {
					const out: Record<string, unknown> = {}
					for (const [key, value] of Object.entries(step)) {
						if (key === 'down' || key === 'up' || key === 'rotate_left' || key === 'rotate_right') {
							out[key] = filterEntries(value, 0)
						} else if (/^\d+$/.test(key)) {
							const group = value as PresetEntryView | undefined
							if (Array.isArray(value)) {
								out[key] = filterEntries(value, 0)
							} else if (group && Array.isArray(group.actions)) {
								out[key] = { ...group, actions: filterEntries(group.actions, 0) }
							} else {
								out[key] = value
							}
						} else {
							out[key] = value
						}
					}
					return out
				})
			: preset.steps) as unknown as typeof preset.steps

		return { feedbacks, steps, droppedInternal, droppedStoreResult }
	}

	const presetsWithInvalidActionIds: string[] = []
	const presetsWithInvalidFeedbackIds: string[] = []
	const presetsWithInvalidActionOptionKeys: string[] = []
	const presetsWithInvalidFeedbackOptionKeys: string[] = []
	const presetsWithInvalidElements: string[] = []
	const presetsWithInvalidStyleOverrideRefs: string[] = []
	const presetsWithDisallowedInternalIds: string[] = []
	const presetsWithInvalidStoreResults: string[] = []
	const presetsWithInvalidLocalVariables: string[] = []
	const presetsWithInvalidLocalVariableInputs: string[] = []
	const localVariableValuesInvalidForInput = new Set<string>()
	const presetsFailedValidation: string[] = []

	/**
	 * Validate and sanitise a single `simple`/`layered` preset definition. Returns the sanitised preset,
	 * or `null` if it could not be validated (any failure is recorded in the warning collections above).
	 * Entries with an unrecognised `type` (the data is untrusted at runtime) are silently skipped (`null`).
	 */
	function sanitiseOnePreset(preset: CompanionPresetDefinition<any>): CompanionPresetDefinition<any> | null {
		if (preset.type !== 'simple' && preset.type !== 'layered') return null

		const presetName = typeof preset.name === 'string' ? preset.name : 'Unknown'

		try {
			// --- Structural validation ---
			if (!Array.isArray(preset.steps)) {
				presetsFailedValidation.push(presetName)
				return null
			}
			if (!Array.isArray(preset.feedbacks)) {
				presetsFailedValidation.push(presetName)
				return null
			}
			if (preset.type === 'simple' && (!preset.style || typeof preset.style !== 'object')) {
				presetsFailedValidation.push(presetName)
				return null
			}

			let sanitisedPreset = preset

			// --- layered-specific validation ---
			if (preset.type === 'layered') {
				if (!Array.isArray(preset.elements)) {
					presetsFailedValidation.push(presetName)
					return null
				}
				const elemParsed = z.array(elementSchema).safeParse(preset.elements)
				if (!elemParsed.success) {
					presetsWithInvalidElements.push(presetName)
					return null
				}
				// `elemParsed.data` is the zod-validated element tree; the schema's inferred type does not line
				// up with the manifest-driven element type, so cast just that property back to the preset's
				// element shape (the rest of the object keeps its precise type).
				sanitisedPreset = { ...preset, elements: elemParsed.data }
				// Validate that style override element IDs reference declared elements
				const elementIds = collectElementIds(elemParsed.data)
				let hasInvalidRef = false
				outerFeedback: for (const feedback of preset.feedbacks) {
					if (!Array.isArray(feedback?.styleOverrides)) continue
					for (const override of feedback.styleOverrides) {
						if (typeof override?.elementId === 'string' && !elementIds.has(override.elementId)) {
							hasInvalidRef = true
							break outerFeedback
						}
					}
				}
				if (hasInvalidRef) presetsWithInvalidStyleOverrideRefs.push(presetName)
			}

			// --- Drop local variables the module is not allowed to use ---
			const filteredLocalVariables = dropDisallowedLocalVariables(sanitisedPreset)
			if (filteredLocalVariables.localVariables !== sanitisedPreset.localVariables) {
				sanitisedPreset = { ...sanitisedPreset, localVariables: filteredLocalVariables.localVariables }
			}
			if (filteredLocalVariables.dropped) presetsWithInvalidLocalVariables.push(presetName)
			if (filteredLocalVariables.droppedInput) presetsWithInvalidLocalVariableInputs.push(presetName)
			for (const variableName of filteredLocalVariables.invalidStartupValues) {
				localVariableValuesInvalidForInput.add(`${presetName}: ${variableName}`)
			}

			// --- Drop internal:* entries the module is not allowed to reference, and invalid storeResults ---
			const filtered = dropDisallowedEntries(sanitisedPreset)
			sanitisedPreset = {
				...sanitisedPreset,
				feedbacks: filtered.feedbacks,
				steps: filtered.steps,
			} as CompanionPresetDefinition<any>
			if (filtered.droppedInternal) presetsWithDisallowedInternalIds.push(presetName)
			if (filtered.droppedStoreResult) presetsWithInvalidStoreResults.push(presetName)

			// --- Validate feedback/action IDs and option keys, recursing into building-block children ---
			let hasInvalidFeedback = false
			let hasInvalidFeedbackOptionKeys = false
			let hasInvalidAction = false
			let hasInvalidActionOptionKeys = false

			const hasUnknownOptionKeys = (def: { options: Array<{ id: string }> } | undefined, options: unknown): boolean => {
				if (!def || !options || typeof options !== 'object') return false
				const validKeys = new Set(def.options.map((f) => f.id))
				for (const key of Object.keys(options)) {
					if (!validKeys.has(key)) return true
				}
				return false
			}

			const validateFeedbackEntry = (feedback: PresetEntryView | undefined, depth: number): void => {
				const feedbackId = feedback?.feedbackId
				// internal references are handled by the filtering above, not validated here
				if (!isInternalId(feedbackId)) {
					if (typeof feedbackId !== 'string' || !validFeedbackIds.has(feedbackId)) {
						hasInvalidFeedback = true
					} else if (hasUnknownOptionKeys(feedbacksManager.getDefinition(feedbackId), feedback?.options)) {
						hasInvalidFeedbackOptionKeys = true
					}
				}
				validateChildren(feedback, depth)
			}

			const validateActionEntry = (action: PresetEntryView | undefined, depth: number): void => {
				const actionId = action?.actionId
				// internal references are handled by the filtering above, not validated here
				if (!isInternalId(actionId)) {
					if (typeof actionId !== 'string' || !validActionIds.has(actionId)) {
						hasInvalidAction = true
					} else if (hasUnknownOptionKeys(actionsManager.getDefinition(actionId), action?.options)) {
						hasInvalidActionOptionKeys = true
					}
				}
				validateChildren(action, depth)
			}

			/** Validate the child groups of a building-block entry, dispatching each child by its shape */
			const validateChildren = (entry: PresetEntryView | undefined, depth: number): void => {
				if (depth > MAX_PRESET_NESTING_DEPTH) return
				if (!entry || !entry.children || typeof entry.children !== 'object') return
				for (const childEntries of Object.values(entry.children)) {
					if (!Array.isArray(childEntries)) continue
					for (const child of childEntries) {
						// Child groups hold feedbacks (eg condition groups) or actions; dispatch by shape
						const childView = child as PresetEntryView | undefined
						if (childView && typeof childView === 'object' && 'feedbackId' in childView) {
							validateFeedbackEntry(childView, depth + 1)
						} else {
							validateActionEntry(childView, depth + 1)
						}
					}
				}
			}

			// Validate the sanitised preset, so the children of dropped internal entries are not validated
			for (const feedback of sanitisedPreset.feedbacks) {
				validateFeedbackEntry(feedback, 0)
			}

			for (const step of sanitisedPreset.steps) {
				if (!step || typeof step !== 'object') continue
				for (const [key, value] of Object.entries(step)) {
					let actions: unknown
					if (key === 'down' || key === 'up' || key === 'rotate_left' || key === 'rotate_right') {
						actions = value
					} else if (/^\d+$/.test(key)) {
						// Numbered delay-group properties
						actions = Array.isArray(value) ? value : (value as PresetEntryView | undefined)?.actions
					} else {
						continue
					}
					if (!Array.isArray(actions)) continue
					for (const action of actions) {
						validateActionEntry(action, 0)
					}
				}
			}

			if (hasInvalidFeedback) presetsWithInvalidFeedbackIds.push(presetName)
			if (hasInvalidFeedbackOptionKeys) presetsWithInvalidFeedbackOptionKeys.push(presetName)
			if (hasInvalidAction) presetsWithInvalidActionIds.push(presetName)
			if (hasInvalidActionOptionKeys) presetsWithInvalidActionOptionKeys.push(presetName)

			return sanitisedPreset
		} catch (_e) {
			presetsFailedValidation.push(presetName)
			return null
		}
	}

	for (const [_id, preset] of Object.entries(presets)) {
		if (!preset) continue
		if (BANNED_PROPS.has(_id)) {
			presetsFailedValidation.push('name' in preset && typeof preset.name === 'string' ? preset.name : _id)
			continue
		}

		// An `alternatives` entry groups several variants of the same logical preset. Validate each
		// variant independently, dropping only the individually-invalid ones (the host application
		// decides which surviving variant to surface). The group is dropped only if none survive.
		if (preset.type === 'alternatives') {
			if (!Array.isArray(preset.variants)) {
				presetsFailedValidation.push(_id)
				continue
			}
			const sanitisedVariants: CompanionPresetDefinition<any>[] = []
			for (const variant of preset.variants) {
				if (!variant) continue
				const sanitisedVariant = sanitiseOnePreset(variant)
				if (sanitisedVariant) sanitisedVariants.push(sanitisedVariant)
			}
			if (sanitisedVariants.length > 0) {
				result.presets[_id] = { ...preset, variants: sanitisedVariants }
			} else {
				// An empty (or entirely-dropped) group would otherwise vanish with no feedback; surface it the
				// same as a malformed non-array group so the author knows why the preset disappeared.
				presetsFailedValidation.push(_id)
			}
			continue
		}

		const sanitisedPreset = sanitiseOnePreset(preset)
		if (sanitisedPreset) result.presets[_id] = sanitisedPreset
	}

	if (presetsFailedValidation.length > 0) {
		logger.warn(
			`The following preset definitions have errors and could not be validated: ${presetsFailedValidation
				.sort()
				.join(', ')}`,
		)
	}
	if (presetsWithInvalidFeedbackIds.length > 0) {
		logger.warn(
			`The following preset definitions reference unknown feedback definitions: ${presetsWithInvalidFeedbackIds
				.sort()
				.join(', ')}`,
		)
	}
	if (presetsWithInvalidActionIds.length > 0) {
		logger.warn(
			`The following preset definitions reference unknown action definitions: ${presetsWithInvalidActionIds
				.sort()
				.join(', ')}`,
		)
	}
	if (presetsWithInvalidFeedbackOptionKeys.length > 0) {
		logger.warn(
			`The following preset definitions reference unknown feedback option keys: ${presetsWithInvalidFeedbackOptionKeys
				.sort()
				.join(', ')}`,
		)
	}
	if (presetsWithInvalidActionOptionKeys.length > 0) {
		logger.warn(
			`The following preset definitions reference unknown action option keys: ${presetsWithInvalidActionOptionKeys
				.sort()
				.join(', ')}`,
		)
	}
	if (presetsWithDisallowedInternalIds.length > 0) {
		logger.warn(
			`The following preset definitions reference internal actions/feedbacks which are not available to this module (unknown id, or the module's api version is too old) and have been removed: ${presetsWithDisallowedInternalIds
				.sort()
				.join(', ')}`,
		)
	}
	if (presetsWithInvalidStoreResults.length > 0) {
		logger.warn(
			`The following preset definitions have actions storing their result to an unknown or non-simple local variable, from an action which does not return a result, or the module's api version is too old. These have been removed: ${presetsWithInvalidStoreResults
				.sort()
				.join(', ')}`,
		)
	}
	if (presetsWithInvalidLocalVariables.length > 0) {
		logger.warn(
			`The following preset definitions have expression local variables which are malformed, or the module's api version is too old. These have been removed: ${presetsWithInvalidLocalVariables
				.sort()
				.join(', ')}`,
		)
	}
	if (presetsWithInvalidLocalVariableInputs.length > 0) {
		logger.warn(
			`The following preset definitions have local variables with an input field which is malformed, or the module's api version is too old. The input fields have been removed: ${presetsWithInvalidLocalVariableInputs
				.sort()
				.join(', ')}`,
		)
	}
	if (presetsWithInvalidElements.length > 0) {
		logger.warn(
			`The following layered preset definitions contain invalid elements: ${presetsWithInvalidElements
				.sort()
				.join(', ')}`,
		)
	}
	if (presetsWithInvalidStyleOverrideRefs.length > 0) {
		logger.warn(
			`The following layered preset definitions contain feedback style overrides referencing unknown element IDs: ${presetsWithInvalidStyleOverrideRefs
				.sort()
				.join(', ')}`,
		)
	}

	if (localVariableValuesInvalidForInput.size > 0) {
		logger.warn(
			`The following preset local variables have startup or template values which are not valid for their input: ${Array.from(
				localVariableValuesInvalidForInput,
			)
				.sort()
				.join(', ')}`,
		)
	}

	return result.presets
}

/**
 * Validate the structure of the presets, against the presets it references
 * @param presetIds The ids of all the presets the module has defined, including any which failed validation
 * @param presets The sanitised presets
 */
export function checkPresetStructure(
	structure: CompanionPresetSection<any>[],
	presetIds: ReadonlySet<string>,
	presets: Readonly<CompanionPresetDefinitions<any>>,
	apiFeatures: PresetApiFeatures,
): CompanionPresetSection<any>[] {
	const result: {
		structure: CompanionPresetSection<any>[]
		presets: Readonly<CompanionPresetDefinitions<any>>
	} = {
		structure: [],
		presets,
	}
	const localVariableValuesInvalidForInput = new Set<string>()

	// Cross-reference validation between structure and presets
	const referencedPresetIds = new Set<string>()

	/** Check the simple local variables a template group sets, for a missing `input` or values it can't show */
	function checkTemplatedVariables(group: CompanionPresetGroupTemplate<any>): {
		withoutInput: Set<string>
		invalidValues: Set<string>
	} {
		const withoutInput = new Set<string>()
		const invalidValues = new Set<string>()

		const preset = result.presets[group.presetId]
		if (!preset) return { withoutInput, invalidValues }

		const valuesByName = new Map<string, (JsonValue | undefined)[]>()
		if (group.commonVariableValues && typeof group.commonVariableValues === 'object') {
			for (const [name, value] of Object.entries(group.commonVariableValues)) valuesByName.set(name, [value])
		}
		if (typeof group.templateVariableName === 'string') {
			const templateValues = Array.isArray(group.templateValues) ? group.templateValues.map((v) => v?.value) : []
			valuesByName.set(group.templateVariableName, templateValues)
		}

		const variants = preset.type === 'alternatives' ? preset.variants : [preset]
		for (const variant of variants) {
			if (!Array.isArray(variant.localVariables)) continue
			for (const localVariable of variant.localVariables) {
				if (localVariable?.variableType !== 'simple') continue
				const values = valuesByName.get(localVariable.variableName)
				if (!values) continue

				const input = localVariable.input
				if (!input) {
					withoutInput.add(localVariable.variableName)
				} else if (values.some((value) => value !== undefined && !isValueValidForInput(input, value))) {
					invalidValues.add(localVariable.variableName)
				}
			}
		}
		return { withoutInput, invalidValues }
	}
	const templatedVariablesWithoutInput = new Set<string>()

	// Companion keys sections by id, and the definitions of a section by id, so any duplicates are lost
	const seenSectionIds = new Set<string>()
	const duplicateSectionIds = new Set<string>()
	const duplicateDefinitionIds = new Set<string>()

	for (const section of structure) {
		if (typeof section.id === 'string') {
			if (seenSectionIds.has(section.id)) duplicateSectionIds.add(section.id)
			seenSectionIds.add(section.id)
		}

		if (!Array.isArray(section.definitions)) continue

		const seenDefinitionIds = new Set<string>()
		const checkDefinitionId = (id: unknown): void => {
			if (typeof id !== 'string') return
			if (seenDefinitionIds.has(id)) duplicateDefinitionIds.add(`${section.id}/${id}`)
			seenDefinitionIds.add(id)
		}

		for (const def of section.definitions) {
			if (typeof def === 'string') {
				// Direct preset reference
				referencedPresetIds.add(def)
				checkDefinitionId(def)
			} else if (def && typeof def === 'object') {
				// Preset group
				checkDefinitionId(def.id)
				if (def.type === 'simple' && 'presets' in def && Array.isArray(def.presets)) {
					for (const presetId of def.presets) {
						if (typeof presetId === 'string') {
							referencedPresetIds.add(presetId)
						}
					}
				} else if (def.type === 'template' && 'presetId' in def && typeof def.presetId === 'string') {
					referencedPresetIds.add(def.presetId)
					if (apiFeatures.localVariableInputs) {
						const checked = checkTemplatedVariables(def)
						for (const variableName of checked.withoutInput) {
							templatedVariablesWithoutInput.add(`${section.id}/${def.id}: ${variableName}`)
						}
						for (const variableName of checked.invalidValues) {
							localVariableValuesInvalidForInput.add(`${section.id}/${def.id}: ${variableName}`)
						}
					}
				}
			}
		}

		result.structure.push(section)
	}

	if (duplicateSectionIds.size > 0) {
		logger.warn(
			`The following preset section ids are used more than once, only one of each will be shown: ${Array.from(
				duplicateSectionIds,
			)
				.sort()
				.join(', ')}`,
		)
	}

	if (duplicateDefinitionIds.size > 0) {
		logger.warn(
			`The following preset definition ids are used more than once within their section, only one of each will be shown: ${Array.from(
				duplicateDefinitionIds,
			)
				.sort()
				.join(', ')}`,
		)
	}

	if (templatedVariablesWithoutInput.size > 0) {
		logger.warn(
			`The following preset template groups set local variables which have no input defined, these will be shown to the user as a plain text input: ${Array.from(
				templatedVariablesWithoutInput,
			)
				.sort()
				.join(', ')}`,
		)
	}

	if (localVariableValuesInvalidForInput.size > 0) {
		logger.warn(
			`The following preset local variables have startup or template values which are not valid for their input: ${Array.from(
				localVariableValuesInvalidForInput,
			)
				.sort()
				.join(', ')}`,
		)
	}

	// Check for presets not referenced by structure
	const presetsNotReferenced: string[] = []
	for (const presetId of presetIds) {
		if (!referencedPresetIds.has(presetId)) {
			presetsNotReferenced.push(presetId)
		}
	}

	// Check for missing presets referenced by structure
	const referencedMissing: string[] = []
	for (const presetId of referencedPresetIds) {
		if (!presetIds.has(presetId)) {
			referencedMissing.push(presetId)
		}
	}

	if (presetsNotReferenced.length > 0) {
		logger.warn(
			`The following preset definitions exist in presets but are not referenced by structure: ${presetsNotReferenced
				.sort()
				.join(', ')}`,
		)
	}

	if (referencedMissing.length > 0) {
		logger.warn(
			`The following presets are referenced in structure but do not exist in presets: ${referencedMissing
				.sort()
				.join(', ')}`,
		)
	}

	return result.structure
}

export class PresetManager {
	readonly #actionManager: ActionManager
	readonly #feedbackManager: FeedbackManager
	readonly #apiFeatures: PresetApiFeatures
	readonly #flushDependencies: () => void

	/** The presets as provided by the module, these get sanitised when they are sent to the host */
	readonly #rawPresets: DefinitionsBatcher<CompanionSomePresetDefinition>
	/** The sanitised presets which the host currently has */
	#sanitisedPresets = new Map<string, CompanionSomePresetDefinition>()

	#structure: CompanionPresetSection<any>[] = []
	#structureChanged = false

	/**
	 * @param flushDependencies Flush any pending definitions which the presets reference, so that they reach the host first
	 */
	constructor(
		actionManager: ActionManager,
		feedbackManager: FeedbackManager,
		apiFeatures: PresetApiFeatures,
		flushDependencies: () => void,
		setPresetDefinitions: (structure: CompanionPresetSection<any>[], presets: CompanionPresetDefinitions<any>) => void,
		updatePresetDefinitions:
			| ((
					structure: CompanionPresetSection<any>[] | null,
					changed: CompanionPresetDefinitions<any>,
					removedIds: string[],
			  ) => void)
			| undefined,
	) {
		this.#actionManager = actionManager
		this.#feedbackManager = feedbackManager
		this.#apiFeatures = apiFeatures
		this.#flushDependencies = flushDependencies

		this.#rawPresets = new DefinitionsBatcher({
			setAll: (rawPresets) => {
				this.#flushDependencies()

				const sanitised = this.#sanitise(rawPresets)
				this.#sanitisedPresets = new Map()
				for (const [id, preset] of Object.entries(sanitised)) {
					if (preset) this.#sanitisedPresets.set(id, preset)
				}

				setPresetDefinitions(this.#takeStructure(), sanitised)
			},
			update: updatePresetDefinitions
				? (changedRaw, removedIds) => {
						this.#flushDependencies()

						const sanitised = this.#sanitise(changedRaw)

						const changed: CompanionPresetDefinitions<any> = {}
						const removed = [...removedIds]
						for (const id of removedIds) {
							this.#sanitisedPresets.delete(id)
						}
						for (const id of changedRaw.keys()) {
							const preset = Object.hasOwn(sanitised, id) ? sanitised[id] : undefined
							if (preset) {
								this.#sanitisedPresets.set(id, preset)
								changed[id] = preset
							} else if (this.#sanitisedPresets.delete(id)) {
								// Failed validation, so remove the previous version rather than leaving it stale
								removed.push(id)
							}
						}

						const structureChanged = this.#structureChanged
						const structure = this.#takeStructure()
						updatePresetDefinitions(structureChanged ? structure : null, changed, removed)
					}
				: undefined,
		})
	}

	/** Send any pending definition changes to the host immediately */
	flushDefinitions(): void {
		this.#rawPresets.flush()
	}

	/**
	 * Add, replace or remove some presets, and optionally replace the structure. Falsy values are removed
	 * @param structure The new structure, or `null` to leave it unchanged
	 * @param replaceAll Whether any presets not included should be removed
	 */
	updateDefinitions(
		structure: CompanionPresetSection<any>[] | null,
		presets: Partial<CompanionPresetDefinitions<any>>,
		replaceAll: boolean,
	): void {
		if (replaceAll) this.#rawPresets.clear()

		for (const [id, preset] of Object.entries(presets)) {
			if (preset) {
				this.#rawPresets.set(id, preset)
			} else if (!replaceAll) {
				this.#rawPresets.delete(id)
			}
		}

		if (structure) {
			this.#structure = Array.isArray(structure) ? structure : []
			this.#structureChanged = true
			this.#rawPresets.markChanged()
		}
	}

	#sanitise(rawPresets: ReadonlyMap<string, CompanionSomePresetDefinition>): CompanionPresetDefinitions<any> {
		return sanitisePresetBodies(
			this.#actionManager,
			this.#feedbackManager,
			Object.fromEntries(rawPresets),
			this.#apiFeatures,
		)
	}

	/** Validate the structure against the current presets, and clear the changed flag */
	#takeStructure(): CompanionPresetSection<any>[] {
		this.#structureChanged = false

		return checkPresetStructure(
			this.#structure,
			new Set(this.#rawPresets.definitions.keys()),
			Object.fromEntries(this.#sanitisedPresets),
			this.#apiFeatures,
		)
	}
}
