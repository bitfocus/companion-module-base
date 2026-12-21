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
} from './shared.js'

/**
 * The input fields of actions, feedbacks and graphics elements, whose values can be expressions.
 * The types of these are inferred, in `../input.ts`
 */

/** The properties shared by every input field */
const inputFieldCommonShape = {
	/** The unique id of this input field within the input group */
	id: z.string(),
	...fieldCommonShape,
	/** An alternate description to show when the field is in expression mode. This will replace the normal description */
	expressionDescription: z.string().optional(),

	/**
	 * A companion expression to check whether this input should be visible, based on the current options selections within the input group
	 *
	 * This is the same syntax as other expressions written inside of Companion.
	 * You can access a value of the current options using `$(options:some_field_id)`.
	 * Note: you can only reference fields which are set to `disableAutoExpression` here, as other fields can be expressions and frequently changing values
	 */
	isVisibleExpression: z.string().optional(),

	/**
	 * Whether to disable support for toggling this field to be an expression
	 * Danger: Be careful if setting this to true for an existing option, if the user has already defined an expression for this,
	 * it will no longer be parsed and will break their configuration.
	 */
	disableAutoExpression: z.boolean().optional(),

	/**
	 * Enabling this will tell companion to validate the value of this field against the definition of the field.
	 * If the computed value for this option does not match the validation rules, it will be passed through unchanged.
	 * If this is not set, then any invalid value will result in the action/feedback being skipped entirely.
	 * Note: This only applies when in expression mode.
	 */
	allowInvalidValues: z.boolean().optional(),
}

/** The properties of a text input, other than its default, for wherever it supports variables */
const textInputWithVariablesPropsShape = {
	...textInputPropsShape,
	/**
	 * Whether variables should be supported in the value mode text
	 * Note: Even if this is false, users can toggle this field to expression mode to use variables
	 */
	useVariables: z.boolean().optional(),
}

export const inputFieldStaticTextSchema = z.object({
	...inputFieldCommonShape,
	type: z.literal('static-text'),
	...staticTextPropsShape,
})

export const inputFieldColorSchema = z.object({
	...inputFieldCommonShape,
	type: z.literal('colorpicker'),
	...colorDefaultShape,
	...colorPropsShape,
})

export const inputFieldTextInputSchema = z.object({
	...inputFieldCommonShape,
	type: z.literal('textinput'),
	...textDefaultShape,
	...textInputWithVariablesPropsShape,
})

export const inputFieldDropdownSchema = z.object({
	...inputFieldCommonShape,
	type: z.literal('dropdown'),
	...dropdownDefaultShape,
	...dropdownPropsShape,
})

export const inputFieldMultiDropdownSchema = z.object({
	...inputFieldCommonShape,
	type: z.literal('multidropdown'),
	...multiDropdownDefaultShape,
	...multiDropdownPropsShape,
})

export const inputFieldNumberSchema = z.object({
	...inputFieldCommonShape,
	type: z.literal('number'),
	...numberDefaultShape,
	...numberPropsShape,
})

export const inputFieldCheckboxSchema = z.object({
	...inputFieldCommonShape,
	type: z.literal('checkbox'),
	...checkboxDefaultShape,
})

export const inputFieldCustomVariableSchema = z.object({
	...inputFieldCommonShape,
	type: z.literal('custom-variable'),
})

/** The input fields of a feedback, or a graphics composite element */
export const feedbackInputFieldSchema = z.discriminatedUnion('type', [
	inputFieldStaticTextSchema,
	inputFieldColorSchema,
	inputFieldTextInputSchema,
	inputFieldDropdownSchema,
	inputFieldMultiDropdownSchema,
	inputFieldNumberSchema,
	inputFieldCheckboxSchema,
])

/** The input fields of an action */
export const actionInputFieldSchema = z.discriminatedUnion('type', [
	...feedbackInputFieldSchema.options,
	inputFieldCustomVariableSchema,
])

/**
 * The input field for editing a preset local variable.
 * This has no `id` or `default`, as the `variableName` and `startupValue` are used, and its value is never an expression.
 */
export const presetLocalVariableInputFieldSchema = z.discriminatedUnion('type', [
	z.object({ ...fieldCommonShape, type: z.literal('textinput'), ...textInputPropsShape }),
	z.object({ ...fieldCommonShape, type: z.literal('dropdown'), ...dropdownPropsShape }),
	z.object({ ...fieldCommonShape, type: z.literal('multidropdown'), ...multiDropdownPropsShape }),
	z.object({ ...fieldCommonShape, type: z.literal('number'), ...numberPropsShape }),
	z.object({ ...fieldCommonShape, type: z.literal('checkbox') }),
	z.object({ ...fieldCommonShape, type: z.literal('colorpicker'), ...colorPropsShape }),
])
