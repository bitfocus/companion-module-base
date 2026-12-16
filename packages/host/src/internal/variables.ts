import {
	createModuleLogger,
	type CompanionVariableDefinition,
	type CompanionVariableDefinitions,
	type CompanionVariableValue,
	type CompanionVariableValues,
} from '@companion-module/base'
import type { HostVariableDefinition, HostVariableValue } from '../context.js'
import { DefinitionsBatcher } from './definitions-batcher.js'
import { BANNED_PROPS, isValidVariableId } from './util.js'

export class VariableManager {
	readonly #logger = createModuleLogger('VariableManager')

	readonly #hostDefinitions: DefinitionsBatcher<HostVariableDefinition>
	readonly #setVariableValues: (values: HostVariableValue[]) => void
	readonly #rejectInvalidVariableIds: boolean
	readonly #isValidationDisabled: () => boolean

	readonly #variableDefinitions = new Map<string, CompanionVariableDefinition>()
	readonly #variableValues = new Map<string, CompanionVariableValue>()
	/** Values to be sent alongside the next variable definitions update */
	#pendingDefinitionValues = new Map<string, HostVariableValue>()

	/**
	 * @param rejectInvalidVariableIds Whether values with invalid ids are dropped, instead of only warned about
	 * @param isValidationDisabled Whether the module has disabled variable validation
	 */
	constructor(
		setVariableDefinitions: (definitions: HostVariableDefinition[], values: HostVariableValue[]) => void,
		updateVariableDefinitions:
			((changed: HostVariableDefinition[], removedIds: string[], values: HostVariableValue[]) => void) | undefined,
		setVariableValues: (values: HostVariableValue[]) => void,
		rejectInvalidVariableIds: boolean,
		isValidationDisabled: () => boolean,
	) {
		this.#hostDefinitions = new DefinitionsBatcher({
			setAll: (definitions) =>
				setVariableDefinitions(definitions.values().toArray(), this.#takePendingDefinitionValues()),
			update: updateVariableDefinitions
				? (changed, removedIds) =>
						updateVariableDefinitions(changed.values().toArray(), removedIds, this.#takePendingDefinitionValues())
				: undefined,
		})
		this.#setVariableValues = setVariableValues
		this.#rejectInvalidVariableIds = rejectInvalidVariableIds
		this.#isValidationDisabled = isValidationDisabled
	}

	/** Send any pending definition changes to the host immediately */
	flushDefinitions(): void {
		this.#hostDefinitions.flush()
	}

	getVariableValue(variableId: string): CompanionVariableValue | undefined {
		return this.#variableValues.get(variableId)
	}

	#takePendingDefinitionValues(): HostVariableValue[] {
		const values = this.#pendingDefinitionValues.values().toArray()
		this.#pendingDefinitionValues = new Map()
		return values
	}

	/**
	 * Add, replace or remove some variable definitions. Falsy values are removed
	 * @param replaceAll Whether any definitions not included should be removed
	 */
	updateVariableDefinitions(variables: Partial<CompanionVariableDefinitions>, replaceAll: boolean): void {
		const validateVariables = !this.#isValidationDisabled()

		const clearValue = (variableId: string) => {
			// Delete any local cached value
			if (this.#variableValues.delete(variableId)) {
				this.#pendingDefinitionValues.set(variableId, { id: variableId, value: undefined })
			}
		}

		if (replaceAll) {
			this.#variableDefinitions.clear()
			this.#hostDefinitions.clear()
		}

		const definitionsWithReservedIds: string[] = []
		const definitionsWithInvalidIds: string[] = []

		for (const [variableId, definition] of Object.entries(variables)) {
			if (BANNED_PROPS.has(variableId)) {
				definitionsWithReservedIds.push(variableId)
				continue
			}
			if (!definition) {
				if (!replaceAll && this.#variableDefinitions.delete(variableId)) {
					this.#hostDefinitions.delete(variableId)
					if (validateVariables) clearValue(variableId)
				}
				continue
			}
			if (!isValidVariableId(variableId)) {
				definitionsWithInvalidIds.push(variableId)
				continue
			}

			this.#hostDefinitions.set(variableId, {
				id: variableId,
				name: definition.name,
			})

			// Remember the definition locally
			this.#variableDefinitions.set(variableId, definition)
			if (!this.#variableValues.has(variableId)) {
				// Give us a local cached value of something
				this.#variableValues.set(variableId, '')
				this.#pendingDefinitionValues.set(variableId, { id: variableId, value: '' })
			}
		}

		if (replaceAll && validateVariables) {
			for (const id of this.#variableValues.keys()) {
				if (!this.#variableDefinitions.has(id)) clearValue(id)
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
	}

	/**
	 * Set the values of some variables.
	 * The caller must ensure any pending definitions have been flushed before this is called
	 */
	setVariableValues(values: CompanionVariableValues): void {
		const hostValues: HostVariableValue[] = []

		const valuesWithReservedIds: string[] = []
		const valuesWithInvalidIds: string[] = []

		for (const [variableId, value] of Object.entries(values)) {
			if (BANNED_PROPS.has(variableId)) {
				valuesWithReservedIds.push(variableId)
				continue
			}
			if (this.#isValidationDisabled()) {
				if (!this.#variableDefinitions.has(variableId) && !isValidVariableId(variableId)) {
					valuesWithInvalidIds.push(variableId)
					// For modules built against base >=2.2 this is a hard failure and the value is dropped.
					// Older modules only get the warning above, and the value is still applied below.
					if (this.#rejectInvalidVariableIds) continue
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
				this.#rejectInvalidVariableIds
					? `Ignoring variable values with invalid ids: ${valuesWithInvalidIds.sort().join(', ')}`
					: `Setting variable values with invalid ids, this will be rejected in a future version: ${valuesWithInvalidIds.sort().join(', ')}`,
			)
		}

		this.#setVariableValues(hostValues)
	}
}
