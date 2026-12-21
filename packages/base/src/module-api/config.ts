import type { JsonObject } from '../common/json-value.js'
import type { StringKeys } from '../util.js'
import type { InstanceTypes } from './base.js'
import type {
	CompanionInputFieldBase,
	CompanionInputFieldBonjourDevice,
	CompanionInputFieldCheckbox,
	CompanionInputFieldColor,
	CompanionInputFieldDropdown,
	CompanionInputFieldMultiDropdown,
	CompanionInputFieldNumber,
	CompanionInputFieldSecret,
	CompanionInputFieldStaticText,
	CompanionInputFieldTextInput,
	DropdownChoice,
} from './input.js'

/**
 * A configuration input field
 */
export interface CompanionConfigField extends CompanionInputFieldBase {
	width: number
}

/**
 * A dropdown config field
 */
export interface CompanionConfigFieldDropdown<TKey extends string = string> extends CompanionInputFieldDropdown<TKey> {
	/**
	 * The choices are provided while the config panel is open, by calling `updateChoices` from `handleConfigPanel`.
	 * The `choices` of the definition are not used.
	 * As the choices only exist while the panel is open, the value is validated as if `allowCustom` were set.
	 * Only supported for fields declared with the `ConfigFields` export.
	 * Default: false
	 */
	dynamicChoices?: boolean
}

/**
 * A multi-select dropdown config field
 */
export interface CompanionConfigFieldMultiDropdown<
	TKey extends string = string,
> extends CompanionInputFieldMultiDropdown<TKey> {
	/**
	 * The choices are provided while the config panel is open, by calling `updateChoices` from `handleConfigPanel`.
	 * The `choices` of the definition are not used.
	 * As the choices only exist while the panel is open, the value is validated as if `allowCustom` were set.
	 * Only supported for fields declared with the `ConfigFields` export.
	 * Default: false
	 */
	dynamicChoices?: boolean
}

/**
 * Some configuration input field
 */
export type SomeCompanionConfigField<TKey extends string = string> = (
	| CompanionInputFieldStaticText
	| CompanionInputFieldColor<TKey>
	| CompanionInputFieldTextInput<TKey>
	| CompanionConfigFieldDropdown<TKey>
	| CompanionConfigFieldMultiDropdown<TKey>
	| CompanionInputFieldNumber<TKey>
	| CompanionInputFieldCheckbox<TKey>
	| CompanionInputFieldBonjourDevice<TKey>
	| CompanionInputFieldSecret<TKey>
) &
	CompanionConfigField

/**
 * The config fields of a module, exported from the entrypoint as `ConfigFields`.
 * Secret fields are keyed by the secrets, other fields by the config.
 *
 * ### Example
 * ```ts
 * export const ConfigFields: CompanionStaticConfigFields<MyTypes> = [ ... ]
 * ```
 */
export type CompanionStaticConfigFields<TManifest extends InstanceTypes = InstanceTypes> = Array<
	| Exclude<SomeCompanionConfigField<StringKeys<TManifest['config']>>, { type: 'secret-text' }>
	| Extract<SomeCompanionConfigField<SecretKeys<TManifest['secrets']>>, { type: 'secret-text' }>
>

/**
 * The keys of the secrets. None when there are no secrets, as `keyof` an empty type would be every string.
 * Distributes, so that a `JsonObject | undefined` gives the keys of the object
 */
type SecretKeys<TSecrets> = TSecrets extends JsonObject ? StringKeys<TSecrets> : never

/**
 * The context of a config panel session, given to `handleConfigPanel`
 */
export interface CompanionConfigPanelContext<TManifest extends InstanceTypes = InstanceTypes> {
	/** Aborted when the last config panel closes or the connection stops. Calls made after this are ignored */
	readonly signal: AbortSignal

	/**
	 * Replace the choices of a `dropdown` or `multidropdown` field which has `dynamicChoices` set.
	 * Call this with an empty array once a search has found nothing, or the field shows as still searching.
	 */
	updateChoices(fieldId: StringKeys<TManifest['config']>, choices: DropdownChoice[]): void

	/**
	 * Replace the text of a `static-text` field.
	 * A field with no label and an empty value is not shown, so this can hide a hint.
	 */
	updateText(fieldId: string, text: string): void
}
