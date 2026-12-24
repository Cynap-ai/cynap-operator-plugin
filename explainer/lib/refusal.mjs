/** Every way the renderer says no: a stable code, what happened, and what the operator does next. */
export class ExplainerRefusal extends Error {
  constructor(code, message, { next, details } = {}) {
    super(message);
    this.code = code;
    this.next = next;
    this.details = details;
  }

  toJSON() {
    return {
      ok: false, code: this.code, message: this.message,
      ...(this.next ? { next: this.next } : {}), ...(this.details ? { details: this.details } : {}),
    };
  }
}
