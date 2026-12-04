/**
 * Uniform server-action result contract (tool-agnostic).
 * Prefer this over mixed `{ error }` / throw / redirect in action facades.
 * Navigation `redirect()` stays in RSC layouts/pages, not inside action helpers.
 */

export type ActionOk<T> = { ok: true; data: T }
export type ActionErr = { ok: false; error: string }
export type ActionResult<T = void> = ActionOk<T> | ActionErr

export function ok(): ActionResult<void>
export function ok<T>(data: T): ActionResult<T>
export function ok<T>(data?: T): ActionResult<T | void> {
  return { ok: true, data } as ActionResult<T | void>
}

export function err(error: string): ActionErr {
  return { ok: false, error }
}

export function isOk<T>(result: ActionResult<T>): result is ActionOk<T> {
  return result.ok === true
}

export function isErr<T>(result: ActionResult<T>): result is ActionErr {
  return result.ok === false
}
