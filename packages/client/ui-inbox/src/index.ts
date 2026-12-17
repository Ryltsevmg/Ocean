/**
 * Node half of the attention inbox plugin. The browser half in `src/client/`
 * owns every contribution; this entry exists so the package appears as an
 * ordinary Loader row.
 * @module @ocean/ocean-client-ui-inbox
 */

/** Loader-visible no-op body; the browser half carries the feature. */
export function apply(): void {}
