/**
 * An ILIKE pattern for "contains `text`" (S10). In LIKE/ILIKE, `%` means "any characters" and `_`
 * means "any one character", so a search for '%' would match every row. Backslash is LIKE's default
 * escape character: escape it first, then the two wildcards, and the user's text matches literally.
 * Still passed as a parameter ($1): escaping wildcards is about meaning, not about SQL injection.
 */
export const containsPattern = (text: string): string => `%${text.replace(/[\\%_]/g, '\\$&')}%`;
