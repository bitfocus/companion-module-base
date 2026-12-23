import z from 'zod'
import {
	checkboxDefaultShape,
	colorDefaultShape,
	colorPropsShape,
	dropdownDefaultShape,
	dropdownPropsShape,
	fieldCommonShape,
	multiDropdownDefaultShape,
	multiDropdownPropsShape,
	numberDefaultShape,
	numberPropsShape,
	staticTextPropsShape,
	textDefaultShape,
	textInputPropsShape,
	textValidationPropsShape,
} from './shared.js'

/**
 * The fields of the config of a connection. Unlike input fields, their values are never expressions.
 * The types of these are inferred, in `../config.ts`
 */

/** The properties shared by every config field */
const configFieldCommonShape = {
	/** The unique id of this field within the config */
	id: z.string(),
	...fieldCommonShape,
	/**
	 * A companion expression to check whether this field should be visible, based on the current values of the config
	 *
	 * This is the same syntax as other expressions written inside of Companion.
	 * You can access a value of the config using `$(options:some_field_id)`.
	 */
	isVisibleExpression: z.string().optional(),
	/**
	 * The width of the field, in a 12 column grid.
	 * Only used by the legacy layout, when `disableNewConfigLayout` is set. The new layout ignores it, except for wrapping
	 * long `static-text` fields when it is unset or more than 6.
	 */
	width: z.number().optional(),
}

/** The properties of a dropdown config field, whose choices can be provided while the config panel is open */
const dynamicChoicesShape = {
	/**
	 * The choices are provided while the config panel is open, by calling `updateChoices` from `handleConfigPanel`.
	 * The `choices` of the definition are not used.
	 * As the choices only exist while the panel is open, the value is validated as if `allowCustom` were set.
	 * Only supported for fields declared with the `ConfigFields` export.
	 * Default: false
	 */
	dynamicChoices: z.boolean().optional(),
}

export const configFieldStaticTextSchema = z.object({
	...configFieldCommonShape,
	type: z.literal('static-text'),
	...staticTextPropsShape,
})

export const configFieldColorSchema = z.object({
	...configFieldCommonShape,
	type: z.literal('colorpicker'),
	...colorDefaultShape,
	...colorPropsShape,
})

export const configFieldTextInputSchema = z.object({
	...configFieldCommonShape,
	type: z.literal('textinput'),
	...textDefaultShape,
	...textInputPropsShape,
})

export const configFieldDropdownSchema = z.object({
	...configFieldCommonShape,
	type: z.literal('dropdown'),
	...dropdownDefaultShape,
	...dropdownPropsShape,
	...dynamicChoicesShape,
})

export const configFieldMultiDropdownSchema = z.object({
	...configFieldCommonShape,
	type: z.literal('multidropdown'),
	...multiDropdownDefaultShape,
	...multiDropdownPropsShape,
	...dynamicChoicesShape,
})

export const configFieldNumberSchema = z.object({
	...configFieldCommonShape,
	type: z.literal('number'),
	...numberDefaultShape,
	...numberPropsShape,
})

export const configFieldCheckboxSchema = z.object({
	...configFieldCommonShape,
	type: z.literal('checkbox'),
	...checkboxDefaultShape,
})

export const configFieldBonjourDeviceSchema = z.object({
	...configFieldCommonShape,
	type: z.literal('bonjour-device'),

	/**
	 * The format of the value
	 * - `address` (default): a `host:port` string
	 * - `service`: a {@link CompanionBonjourService}. Read it with `parseBonjourDeviceValue`, which also converts a
	 *   `host:port` value saved before switching: call it in an upgrade script too
	 */
	valueFormat: z.enum(['address', 'service']).optional(),

	/**
	 * Only for `valueFormat: 'service'`.
	 * An expression giving the identity of a service. Services with the same identity are shown as one choice, and the
	 * selected value is matched to the discovered services by it.
	 * The service is available as `$(service:name)`, `$(service:fqdn)`, `$(service:hostname)`, `$(service:type)`,
	 * `$(service:protocol)` and `$(service:txt)`.
	 *
	 * This must not use the host or port, as they can change.
	 * When several services have the same identity, the one from the first query in the manifest is used.
	 *
	 * Default: `$(service:fqdn)`, which makes each service its own choice.
	 * Use `$(service:name)` to show a device which announces several types once.
	 */
	identityExpression: z.string().optional(),

	/**
	 * Only for `valueFormat: 'service'`.
	 * An expression giving the label of a choice. It can use the same as `identityExpression`, plus `$(service:host)`
	 * and `$(service:port)`.
	 *
	 * Default: `` `${$(service:name)} (${$(service:host)}:${$(service:port)})` ``
	 *
	 * ### Example
	 * ```js
	 * labelExpression: '`${$(service:name)} (${$(service:txt).model})`'
	 * ```
	 */
	labelExpression: z.string().optional(),
})

export const configFieldButtonSchema = z.object({
	...configFieldCommonShape,
	type: z.literal('button'),

	/**
	 * Disable the button while the config panel has unsaved changes, for a press which acts on the saved config
	 * Default: false
	 */
	disabledWhileDirty: z.boolean().optional(),
})

export const configFieldTlsTrustSchema = z.object({
	...configFieldCommonShape,
	type: z.literal('tls-trust'),
})

export const configFieldSecretSchema = z.object({
	...configFieldCommonShape,
	type: z.literal('secret-text'),
	...textDefaultShape,
	...textValidationPropsShape,
})

/** Any config field */
export const configFieldSchema = z.discriminatedUnion('type', [
	configFieldStaticTextSchema,
	configFieldColorSchema,
	configFieldTextInputSchema,
	configFieldDropdownSchema,
	configFieldMultiDropdownSchema,
	configFieldNumberSchema,
	configFieldCheckboxSchema,
	configFieldBonjourDeviceSchema,
	configFieldButtonSchema,
	configFieldTlsTrustSchema,
	configFieldSecretSchema,
])

/** A SHA-256 hash, as lowercase hex */
const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/)

/** The value of a `tls-trust` config field */
export const tlsTrustValueSchema = z.discriminatedUnion('mode', [
	/** Only accept certificates which pass normal verification */
	z.object({ mode: z.literal('verify') }),
	/** Also accept a certificate with this public key, whatever its hostname, expiry and issuer */
	z.object({
		mode: z.literal('pinned'),
		/** The SHA-256 of the public key of the certificate (SPKI DER). This is what is enforced */
		publicKey: sha256HexSchema,
		/** The SHA-256 of the whole certificate (DER), as shown by browsers. For the user to check */
		fingerprint: sha256HexSchema,
		/** The subject of the certificate, for the user */
		subject: z.string().optional(),
		/** The `host:port` the certificate was trusted for, for the user */
		approvedFor: z.string().optional(),
	}),
	/** Accept any certificate. This is insecure */
	z.object({ mode: z.literal('any') }),
])
