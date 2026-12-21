import z from 'zod'

/**
 * The building blocks of the input and config fields.
 *
 * A field is composed from these, rather than extending a base: the properties shared by every field, the properties of
 * its kind (eg a number field), and those of where it is used (eg an action, or the config).
 * The `default` of each kind is separate, as some uses (eg a preset local variable) have no default.
 */

/** The properties shared by every field, wherever it is used */
export const fieldCommonShape = {
	/** The label of the field */
	label: z.string(),
	/** A hover tooltip for this field */
	tooltip: z.string().optional(),
	/** A longer description/summary/notes for this field */
	description: z.string().optional(),
}

export const dropdownChoiceIdSchema = z.union([z.string(), z.number()])

export const dropdownChoiceSchema = z.object({
	/** Value of the option */
	id: dropdownChoiceIdSchema,
	/** Label to show to users */
	label: z.string(),
})

export const colorPresetSchema = z.union([z.string(), z.object({ color: z.string(), title: z.string() })])

export const staticTextPropsShape = {
	/** The text to show */
	value: z.string(),
}

export const colorDefaultShape = {
	/**
	 * The default color value
	 * Can be a color string or a color number
	 * Valid strings are CSS color strings in Hex, RGB, HSL or HSV notation with or without alpha
	 * Valid numbers are 0x0 - 0xffffffff, where the components are ttrrggbb, you can generate the number with combineRgb()
	 *
	 * ### Examples for red
	 * ```
	 * '#f00'
	 * '#ff0000'
	 * '#ff0000ff'
	 * 'rgb(255,0,0)
	 * 'rgba(255, 0, 0, 1.0)
	 * 'hsl(0, 100, 50)'
	 * 'hsv(0, 100, 100)'
	 * 0xff0000
	 * ```
	 */
	default: z.union([z.string(), z.number()]),
}
export const colorPropsShape = {
	/**
	 * This will enable a alpha entry slider and input
	 */
	enableAlpha: z.boolean().optional(),
	/**
	 * Specify if you want the colorpicker returning it's value as a CSS string or as a color number.
	 * This will also be the format stored in the database for this value
	 */
	returnType: z.enum(['string', 'number']).optional(),
	/**
	 * If set, this will override the default colors shown in the swatch.
	 * Enter an array of either color strings or objects with color strings and titles
	 */
	presetColors: z.array(colorPresetSchema).optional(),
}

export const textDefaultShape = {
	/**
	 * The default text value
	 */
	default: z.string().optional(),
}
/** The properties of a text field, which a secret text field also has */
export const textValidationPropsShape = {
	/**
	 * Minimum required length of the value
	 * Note: values may not conform to this, you should validate the value in your code
	 */
	minLength: z.number().optional(),
	/**
	 * A regex to use to inform the user if the current input is valid.
	 * Note: values may not conform to this, you should validate the value in your code
	 */
	regex: z.string().optional(),
}
export const textInputPropsShape = {
	...textValidationPropsShape,
	/** Show as a multiline input field */
	multiline: z.boolean().optional(),
}

export const dropdownDefaultShape = {
	/** The default selected value */
	default: dropdownChoiceIdSchema,
}
export const dropdownPropsShape = {
	/** The possible choices */
	choices: z.array(dropdownChoiceSchema),
	/**
	 * Allow custom values to be defined by the user
	 * Note: These will always come through as strings
	 */
	allowCustom: z.boolean().optional(),
	/** Check custom value against regex */
	regex: z.string().optional(),
	/** The minimum number of entries the dropdown must have before it allows searching */
	minChoicesForSearch: z.number().optional(),
}

export const multiDropdownDefaultShape = {
	/** The default selected values */
	default: z.array(dropdownChoiceIdSchema),
}
export const multiDropdownPropsShape = {
	/** The possible choices */
	choices: z.array(dropdownChoiceSchema),
	/** The minimum number of entries the dropdown must have before it allows searching */
	minChoicesForSearch: z.number().optional(),
	/** The minimum number of selected values */
	minSelection: z.number().optional(),
	/** The maximum number of selected values */
	maxSelection: z.number().optional(),
	/**
	 * If true, the ui should sort the selected values by the order they appear in the choices array
	 * Any custom values will be sorted alphabetically at the end of the list
	 */
	sortSelection: z.boolean().optional(),
}

export const numberDefaultShape = {
	/** The default value */
	default: z.number(),
}
export const numberPropsShape = {
	/**
	 * The minimum value to allow
	 * Note: values may not conform to this, you should validate the value in your code
	 */
	min: z.number(),
	/**
	 * The maximum value to allow
	 * Note: values may not conform to this, you should validate the value in your code
	 */
	max: z.number(),
	/** The stepping of the arrows */
	step: z.number().optional(),
	/** Whether to show a slider for the input */
	range: z.boolean().optional(),
	/** When true, show the min value as a visual -∞ when value <= min */
	showMinAsNegativeInfinity: z.boolean().optional(),
	/** When true, show the max value as a visual ∞ when value >= max */
	showMaxAsPositiveInfinity: z.boolean().optional(),
	/** When value validation occurs, clamp values to the min/max instead of rejecting them as invalid */
	clampValues: z.boolean().optional(),
	/** Whether to only allow integer values */
	asInteger: z.boolean().optional(),
}

export const checkboxDefaultShape = {
	/** The default value */
	default: z.boolean(),
}
