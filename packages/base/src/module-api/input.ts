import type { z } from 'zod'
import type { JsonValue } from '../common/json-value.js'
import type { CompanionConfigFieldBonjourDevice, CompanionConfigFieldSecret } from './config.js'
import type * as Schema from './fields/input-schema.js'
import type { colorPresetSchema } from './fields/shared.js'
import type { WithChoiceIds, WithKey } from './fields/types.js'

export type ExpressionOrValue<T> = { value: T; isExpression: false } | { value: string; isExpression: true }

export type ExpressionOptionsObject<T extends CompanionOptionValues = CompanionOptionValues> = {
	[K in keyof T]: ExpressionOrValue<T[K]> | undefined
}

export type CompanionOptionValues = { [key: string]: JsonValue | undefined }

/**
 * The properties shared by every input field
 * @deprecated Use the type of a specific field, or one of `SomeCompanionActionInputField` or `SomeCompanionFeedbackInputField`
 */
export type CompanionInputFieldBase<TKey extends string = string> = WithKey<
	Omit<z.infer<typeof Schema.actionInputFieldSchema>, 'type'>,
	TKey
> & {
	/** The type of this input field */
	type:
		z.infer<typeof Schema.actionInputFieldSchema>['type'] | 'bonjour-device' | 'secret-text' | 'button' | 'tls-trust'
}

/**
 * A static un-editable line of text
 *
 * Available for actions/feedbacks. See `CompanionConfigFieldStaticText` for config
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
export type CompanionInputFieldStaticText<_TKey extends string = string> = z.infer<
	typeof Schema.inputFieldStaticTextSchema
>

export type CompanionColorPresetValue = z.infer<typeof colorPresetSchema>

/**
 * A colour picker input
 *
 * Available for actions/feedbacks. See `CompanionConfigFieldColor` for config
 * Has three optional configuration properties:
 * - {boolean} `enableAlpha` will show the colour picker with an additional alpha entry
 * - {'string'|'number'} `returnType` do you want to get the results as CSS string or Companion color number
 * - {string[]} `presetColors` replace the default swatch with your own colors when set
 *
 * ### Example
 * ```js
 * {
 * 	id: 'bg',
 * 	type: 'colorpicker',
 * 	label: 'Background color',
 * 	default: 'rgb(255, 0, 0)'
 * }
 * ```
 *
 * ```js
 * {
 * 	id: 'overlay',
 * 	type: 'colorpicker',
 * 	label: 'Overlay color',
 *  enableAlpha: true,
 *  returnType: 'string',
 * 	default: 'rgba(100, 100, 255, 0.3)',
 *  presetColors: ['#000', '#ffffff', {color: 'rgba(255, 0, 0, 0.5)', title: 'semitransparent red'}]
 * }
 * ```
 */
export type CompanionInputFieldColor<TKey extends string = string> = WithKey<
	z.infer<typeof Schema.inputFieldColorSchema>,
	TKey
>

/**
 * A basic text input field
 *
 * Available for actions/feedbacks. See `CompanionConfigFieldTextInput` for config
 *
 * ### Example
 * ```js
 * {
 * 	id: 'val',
 * 	type: 'textinput',
 * 	label: 'Provide name',
 * 	'default': 'Bob'
 * }
 * ```
 */
export type CompanionInputFieldTextInput<TKey extends string = string> = WithKey<
	z.infer<typeof Schema.inputFieldTextInputSchema>,
	TKey
>

export interface DropdownChoice<TId extends JsonValue = string | number> {
	/** Value of the option */
	id: TId
	/** Label to show to users */
	label: string
}

/**
 * A dropdown input field
 *
 * Available for actions/feedbacks. See `CompanionConfigFieldDropdown` for config
 *
 * ### Example
 * ```js
 * {
 * 	id: 'val',
 * 	type: 'dropdown',
 * 	label: 'Select name',
 * 	choices: [
 * 		{ id: 'bob', label: 'Bob' },
 * 		{ id: 'sally', label: 'Sally' },
 * 	],
 * 	default: 'bob'
 * }
 * ```
 */
export type CompanionInputFieldDropdown<
	TKey extends string = string,
	TChoiceId extends JsonValue = string | number,
> = WithChoiceIds<WithKey<z.infer<typeof Schema.inputFieldDropdownSchema>, TKey>, TChoiceId, TChoiceId>

/**
 * A multi-select dropdown input field
 *
 * Available for actions/feedbacks. See `CompanionConfigFieldMultiDropdown` for config
 *
 * ### Example
 * ```js
 * {
 * 	id: 'val',
 * 	type: 'multidropdown',
 * 	label: 'Select name',
 * 	choices: [
 * 		{ id: 'bob', label: 'Bob' },
 * 		{ id: 'sally', label: 'Sally' },
 * 	],
 * 	default: ['bob']
 * }
 * ```
 */
export type CompanionInputFieldMultiDropdown<
	TKey extends string = string,
	TChoiceId extends JsonValue = string | number,
> = WithChoiceIds<WithKey<z.infer<typeof Schema.inputFieldMultiDropdownSchema>, TKey>, TChoiceId, TChoiceId[]>

/**
 * A checkbox input field
 *
 * Available for actions/feedbacks. See `CompanionConfigFieldCheckbox` for config
 *
 * ### Example
 * ```js
 * {
 * 	id: 'doit',
 * 	type: 'checkbox',
 * 	label: 'Do the thing',
 * 	default: true
 * }
 * ```
 */
export type CompanionInputFieldCheckbox<TKey extends string = string> = WithKey<
	z.infer<typeof Schema.inputFieldCheckboxSchema>,
	TKey
>

/**
 * A number input field
 *
 * Available for actions/feedbacks. See `CompanionConfigFieldNumber` for config
 *
 * ### Example
 * ```js
 * {
 * 	id: 'size',
 * 	type: 'number',
 * 	label: 'Target size',
 * 	default: 50,
 * 	min: 0,
 * 	max: 100
 * }
 * ```
 */
export type CompanionInputFieldNumber<TKey extends string = string> = WithKey<
	z.infer<typeof Schema.inputFieldNumberSchema>,
	TKey
>

/**
 * A custom variable picker input
 *
 * Available for actions
 *
 * ### Example
 * ```js
 * {
 * 	id: 'destination',
 * 	type: 'custom-variable',
 * 	label: 'Save result to variable',
 * }
 * ```
 * @deprecated Use the action result flow instead of this
 */
export type CompanionInputFieldCustomVariable<TKey extends string = string> = WithKey<
	z.infer<typeof Schema.inputFieldCustomVariableSchema>,
	TKey
>

/**
 * @deprecated This is only available for config, use `CompanionConfigFieldBonjourDevice`
 */
export type CompanionInputFieldBonjourDevice<TKey extends string = string> = CompanionConfigFieldBonjourDevice<TKey>

/**
 * @deprecated This is only available for config, use `CompanionConfigFieldSecret`
 */
export type CompanionInputFieldSecret<TKey extends string = string> = CompanionConfigFieldSecret<TKey>

/**
 * The value of a `bonjour-device` field with `valueFormat: 'service'`.
 *
 * This is a snapshot of the service from when the user selected it. Companion does not update it when the device
 * changes its txt record, so don't read live state from it.
 *
 * Connect using `host` and `port`, don't resolve `fqdn` or `hostname` yourself: mDNS doesn't work on every network,
 * so a lookup when connecting can fail where the saved address works.
 */
// A type, not an interface, so it can be used in a JsonObject config
export type CompanionBonjourService = {
	/** The instance name, eg "Studio ATEM" */
	name: string
	/** The full name, eg "Studio ATEM._oca._udp.local". null when converted from a `host:port` value */
	fqdn: string | null
	/** The mDNS hostname, eg "atem-1234.local". For display, not for connecting. null when converted from a `host:port` value */
	hostname: string | null
	/** The type of the query it matched, eg "oca". When converted from a `host:port` value, the default given to `parseBonjourDeviceValue` */
	type: string
	/** The protocol of the query it matched. When converted from a `host:port` value, the default given to `parseBonjourDeviceValue` */
	protocol: 'tcp' | 'udp'
	/** The address to connect to */
	host: string
	port: number
	/** The txt record. A key without a value is '' */
	txt: Record<string, string>
}
