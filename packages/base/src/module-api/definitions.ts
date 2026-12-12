import type { StringKeys } from '../util.js'
import type { CompanionActionDefinitions } from './action.js'
import type { InstanceTypes } from './base.js'
import type { CompanionFeedbackDefinitions } from './feedback.js'
import type { CompanionGraphicsCompositeElementDefinitions } from './graphics-composite.js'
import type { CompanionPresetDefinitions, CompanionPresetSection } from './preset/main.js'
import type { CompanionVariableDefinitions } from './variable.js'

/**
 * Manage a set of definitions (actions, feedbacks, variables or composite elements) for this instance.
 *
 * Updates are batched before being sent to Companion, so it is fine to make multiple calls in a row.
 * If you are adding many definitions at once, it is still more efficient to pass them all in a single call.
 */
export interface CompanionDefinitionsApi<TDefinitions extends object> {
	/**
	 * Replace all of the definitions. Any existing definitions which are not included will be removed.
	 * @param definitions The complete set of definitions
	 */
	setAll(definitions: TDefinitions): void

	/**
	 * Add or replace some definitions, leaving any others untouched.
	 * Entries with a falsy value (eg `undefined`) are ignored, use `remove` to remove definitions.
	 * @param definitions The definitions to add or replace
	 */
	set(definitions: Partial<TDefinitions>): void

	/**
	 * Remove some definitions
	 * @param ids The ids of the definitions to remove
	 */
	remove(ids: StringKeys<TDefinitions>[]): void
}

/**
 * Manage the action definitions for this instance
 */
export type CompanionActionDefinitionsApi<TManifest extends InstanceTypes = InstanceTypes> = CompanionDefinitionsApi<
	CompanionActionDefinitions<TManifest['actions']>
>

/**
 * Manage the feedback definitions for this instance
 */
export type CompanionFeedbackDefinitionsApi<TManifest extends InstanceTypes = InstanceTypes> = CompanionDefinitionsApi<
	CompanionFeedbackDefinitions<TManifest['feedbacks']>
>

/**
 * Manage the variable definitions for this instance
 */
export type CompanionVariableDefinitionsApi<TManifest extends InstanceTypes = InstanceTypes> = CompanionDefinitionsApi<
	CompanionVariableDefinitions<TManifest['variables']>
>

/**
 * Manage the composite graphics element definitions for this instance
 */
export type CompanionCompositeElementDefinitionsApi<TManifest extends InstanceTypes = InstanceTypes> =
	CompanionDefinitionsApi<CompanionGraphicsCompositeElementDefinitions<TManifest['compositeElements']>>

/**
 * Manage the preset definitions for this instance.
 *
 * The structure (the sections, groups and their order) is always replaced as a whole, while the presets
 * it references can be added, replaced or removed individually.
 *
 * Updates are batched before being sent to Companion, so it is fine to make multiple calls in a row.
 */
export interface CompanionPresetDefinitionsApi<TManifest extends InstanceTypes = InstanceTypes> {
	/**
	 * Replace the structure and all of the presets. Any existing presets which are not included will be removed.
	 * @param structure The structure of the preset sections
	 * @param presets The complete set of presets
	 */
	setAll(structure: CompanionPresetSection<TManifest>[], presets: CompanionPresetDefinitions<TManifest>): void

	/**
	 * Replace the structure, leaving the presets untouched
	 * @param structure The structure of the preset sections
	 */
	setStructure(structure: CompanionPresetSection<TManifest>[]): void

	/**
	 * Add or replace some presets, leaving any others untouched.
	 * Entries with a falsy value (eg `undefined`) are ignored, use `remove` to remove presets.
	 * Remember to update the structure with `setStructure` if these presets are new
	 * @param presets The presets to add or replace
	 */
	set(presets: CompanionPresetDefinitions<TManifest>): void

	/**
	 * Remove some presets.
	 * Remember to update the structure with `setStructure` to stop referencing them
	 * @param ids The ids of the presets to remove
	 */
	remove(ids: string[]): void
}

/**
 * @internal
 */
export class CompanionPresetDefinitionsApiImpl<
	TManifest extends InstanceTypes,
> implements CompanionPresetDefinitionsApi<TManifest> {
	readonly #update: (
		structure: CompanionPresetSection<TManifest>[] | null,
		presets: CompanionPresetDefinitions<TManifest>,
		replaceAll: boolean,
	) => void

	constructor(
		update: (
			structure: CompanionPresetSection<TManifest>[] | null,
			presets: CompanionPresetDefinitions<TManifest>,
			replaceAll: boolean,
		) => void,
	) {
		this.#update = update
	}

	setAll(structure: CompanionPresetSection<TManifest>[], presets: CompanionPresetDefinitions<TManifest>): void {
		this.#update(structure, presets, true)
	}

	setStructure(structure: CompanionPresetSection<TManifest>[]): void {
		this.#update(structure, {}, false)
	}

	set(presets: CompanionPresetDefinitions<TManifest>): void {
		const filtered: CompanionPresetDefinitions<TManifest> = {}
		let any = false
		for (const [id, preset] of Object.entries(presets)) {
			if (!preset) continue
			filtered[id] = preset
			any = true
		}
		if (!any) return

		this.#update(null, filtered, false)
	}

	remove(ids: string[]): void {
		if (ids.length === 0) return

		const presets: CompanionPresetDefinitions<TManifest> = {}
		for (const id of ids) {
			presets[id] = undefined
		}
		this.#update(null, presets, false)
	}
}

/**
 * @internal
 */
export class CompanionDefinitionsApiImpl<TDefinitions extends object> implements CompanionDefinitionsApi<TDefinitions> {
	readonly #update: (definitions: Partial<TDefinitions>, replaceAll: boolean) => void

	constructor(update: (definitions: Partial<TDefinitions>, replaceAll: boolean) => void) {
		this.#update = update
	}

	setAll(definitions: TDefinitions): void {
		this.#update(definitions, true)
	}

	set(definitions: Partial<TDefinitions>): void {
		const filtered: Partial<Record<string, unknown>> = {}
		let any = false
		for (const [id, definition] of Object.entries(definitions)) {
			if (!definition) continue
			filtered[id] = definition
			any = true
		}
		if (!any) return

		this.#update(filtered as Partial<TDefinitions>, false)
	}

	remove(ids: StringKeys<TDefinitions>[]): void {
		if (ids.length === 0) return

		const definitions: Partial<Record<string, undefined>> = {}
		for (const id of ids) {
			definitions[id] = undefined
		}
		this.#update(definitions as Partial<TDefinitions>, false)
	}
}
