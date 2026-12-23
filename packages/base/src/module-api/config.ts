import type { z } from 'zod'
import type { JsonObject } from '../common/json-value.js'
import type { StringKeys } from '../util.js'
import type { InstanceTypes } from './base.js'
import type * as Schema from './fields/config-schema.js'
import type { WithKey } from './fields/types.js'
import type { DropdownChoice } from './input.js'

/**
 * The properties shared by every config field
 * @deprecated Use the type of a specific field, or `SomeCompanionConfigField`
 */
export type CompanionConfigField = Omit<z.infer<typeof Schema.configFieldSchema>, 'type'> & {
	/** The type of this config field */
	type: SomeCompanionConfigField['type']
}

/**
 * A static un-editable line of text
 *
 * ### Example
 * ```js
 * {
 * 	id: 'important-line',
 * 	type: 'static-text',
 * 	label: 'Important info',
 * 	value: 'Some message here'
 * }
 * ```
 */
export type CompanionConfigFieldStaticText = z.infer<typeof Schema.configFieldStaticTextSchema>

/**
 * A colour picker config field
 */
export type CompanionConfigFieldColor<TKey extends string = string> = WithKey<
	z.infer<typeof Schema.configFieldColorSchema>,
	TKey
>

/**
 * A text config field
 */
export type CompanionConfigFieldTextInput<TKey extends string = string> = WithKey<
	z.infer<typeof Schema.configFieldTextInputSchema>,
	TKey
>

/**
 * A dropdown config field
 */
export type CompanionConfigFieldDropdown<TKey extends string = string> = WithKey<
	z.infer<typeof Schema.configFieldDropdownSchema>,
	TKey
>

/**
 * A multi-select dropdown config field
 */
export type CompanionConfigFieldMultiDropdown<TKey extends string = string> = WithKey<
	z.infer<typeof Schema.configFieldMultiDropdownSchema>,
	TKey
>

/**
 * A number config field
 */
export type CompanionConfigFieldNumber<TKey extends string = string> = WithKey<
	z.infer<typeof Schema.configFieldNumberSchema>,
	TKey
>

/**
 * A checkbox config field
 */
export type CompanionConfigFieldCheckbox<TKey extends string = string> = WithKey<
	z.infer<typeof Schema.configFieldCheckboxSchema>,
	TKey
>

/**
 * A config field to list and select devices discovered with a bonjour query
 *
 * Note: Bonjour does not work in all environments, so the user is always able to select 'Manual' (null).
 * You must make sure to handle this, we recommend using the `isVisibleExpression` to hide the manual input fields when a bonjour device is selected.
 *
 * ### Example
 * ```js
 * {
 * 	id: 'my-device',
 * 	type: 'bonjour-device',
 * 	label: 'Device'
 * }
 * ```
 *
 * By default the value is a `host:port` string. Set `valueFormat: 'service'` to get a {@link CompanionBonjourService}
 * instead, which says which query matched and includes the txt record.
 */
export type CompanionConfigFieldBonjourDevice<TKey extends string = string> = WithKey<
	z.infer<typeof Schema.configFieldBonjourDeviceSchema>,
	TKey
>

/**
 * A button, which runs a handler registered with `onButtonPress` from `handleConfigPanel`.
 * It has no value. The button is disabled while no handler is registered, and while a press is running.
 * Only supported for fields declared with the `ConfigFields` export, by a module which implements `handleConfigPanel`.
 *
 * ### Example
 * ```js
 * {
 * 	id: 'rescan',
 * 	type: 'button',
 * 	label: 'Rescan network'
 * }
 * ```
 */
export type CompanionConfigFieldButton = z.infer<typeof Schema.configFieldButtonSchema>

/**
 * A text config field for secret values
 *
 * Note: the value for this will be in the secrets store, not the config store.
 *
 * ### Example
 * ```js
 * {
 * 	id: 'password',
 * 	type: 'secret-text',
 * 	label: 'Password'
 * }
 * ```
 */
export type CompanionConfigFieldSecret<TKey extends string = string> = WithKey<
	z.infer<typeof Schema.configFieldSecretSchema>,
	TKey
>

/**
 * Some configuration field
 */
export type SomeCompanionConfigField<TKey extends string = string> =
	| CompanionConfigFieldStaticText
	| CompanionConfigFieldColor<TKey>
	| CompanionConfigFieldTextInput<TKey>
	| CompanionConfigFieldDropdown<TKey>
	| CompanionConfigFieldMultiDropdown<TKey>
	| CompanionConfigFieldNumber<TKey>
	| CompanionConfigFieldCheckbox<TKey>
	| CompanionConfigFieldBonjourDevice<TKey>
	| CompanionConfigFieldButton
	| CompanionConfigFieldSecret<TKey>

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

	/**
	 * Handle presses of a `button` field, for the rest of this session.
	 * Registering a handler for the same field again replaces the previous one.
	 * The button is disabled while no handler is registered, and while a press is running.
	 * If the handler throws or rejects, the error is shown in the config panel.
	 * @returns A function which removes this handler. It does nothing once the handler has been replaced
	 */
	onButtonPress(fieldId: string, handler: CompanionConfigPanelButtonHandler): () => void
}

/**
 * Handles a press of a `button` config field
 */
export type CompanionConfigPanelButtonHandler = (press: CompanionConfigPanelButtonPress) => void | Promise<void>

/**
 * A press of a `button` config field
 */
export interface CompanionConfigPanelButtonPress {
	/** Aborted when the config panel session ends, which a long running press should stop for */
	readonly signal: AbortSignal
}
