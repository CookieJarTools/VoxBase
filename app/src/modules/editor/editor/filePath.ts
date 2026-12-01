import { Facet } from '@codemirror/state'

/** The path of the file an editor shows, for extensions that need to know it. */
export const filePath = Facet.define<string, string>({ combine: (values) => values[0] ?? '' })
