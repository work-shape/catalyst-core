/**
 * True outside production: in tests and a dev run, where the platform checks what it would
 * otherwise trust, such as an audit payload against its event's schema. Without a `process`,
 * as in a browser bundle, it behaves as in production. The one place this package reads the
 * environment.
 */
export function checksInvariants(): boolean {
  return typeof process !== "undefined" && process.env.NODE_ENV !== "production";
}
