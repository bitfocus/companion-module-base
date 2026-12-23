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
 * A field for the user to decide which TLS certificates to trust, for connecting to a device which uses a self-signed
 * certificate. Companion owns the value: the module reads it, but never writes it.
 * Use it with `createTlsVerifier`, which checks the certificates and reports the ones which are not trusted, for the user
 * to approve.
 * Only supported for fields declared with the `ConfigFields` export.
 *
 * The value is a {@link CompanionTlsTrustValue}, and starts as `{ mode: 'verify' }`. A module adding this field to an
 * existing config should use `CreateTlsTrustUpgradeScript`.
 *
 * ### Example
 * ```js
 * {
 * 	id: 'tlsTrust',
 * 	type: 'tls-trust',
 * 	label: 'TLS certificate'
 * }
 * ```
 */
export type CompanionConfigFieldTlsTrust<TKey extends string = string> = WithKey<
	z.infer<typeof Schema.configFieldTlsTrustSchema>,
	TKey
>

/**
 * The value of a `tls-trust` config field
 * - `verify`: only accept certificates which pass normal verification
 * - `pinned`: also accept a certificate with the pinned public key, whatever its hostname, expiry and issuer
 * - `any`: accept any certificate. This is insecure
 */
export type CompanionTlsTrustValue = z.infer<typeof Schema.tlsTrustValueSchema>

/**
 * Why a certificate is not trusted
 * - `self-signed`: the certificate is signed by itself, or by a CA which is not trusted
 * - `expired`: the certificate has expired, or is not valid yet
 * - `unknown-issuer`: the issuer of the certificate is not known
 * - `wrong-hostname`: the certificate is not for the host which was connected to
 * - `changed`: the certificate does not have the pinned public key
 * - `other`: something else, see `errorCode`
 */
export type CompanionUntrustedCertificateReason =
	'self-signed' | 'expired' | 'unknown-issuer' | 'wrong-hostname' | 'changed' | 'other'

/**
 * A certificate which was not trusted, for the user to approve. Reported with `reportUntrustedCertificate`
 */
export interface CompanionUntrustedCertificate {
	/** The host which was connected to */
	host: string
	/** The port which was connected to */
	port: number
	/** The SHA-256 of the public key of the certificate (SPKI DER), as lowercase hex */
	publicKey: string
	/** The SHA-256 of the whole certificate (DER), as lowercase hex */
	fingerprint: string
	/** Why the certificate is not trusted */
	reason: CompanionUntrustedCertificateReason
	/** The error code given by node, eg `DEPTH_ZERO_SELF_SIGNED_CERT` */
	errorCode?: string
	/** The subject of the certificate */
	subject?: string
	/** The issuer of the certificate */
	issuer?: string
	/** When the certificate expires, as an ISO 8601 string */
	validTo?: string
}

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
	| CompanionConfigFieldTlsTrust<TKey>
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
