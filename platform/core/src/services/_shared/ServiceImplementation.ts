/**
 * The members a UI provider lends to one service instance, such as `show`,
 * `hide` or a custom component. Each service owns its own instance, so two
 * viewers on one page never call each other's providers.
 *
 * A member is its default until a binding sets it. The release a binding
 * returns restores the defaults of only the members that binding still holds:
 * releasing a binding that a newer one replaced changes nothing.
 */
export class ServiceImplementation<T extends object> {
  private readonly defaults: Readonly<T>;
  private readonly members: T;
  private readonly holders = new Map<keyof T, object>();
  private readonly listeners = new Set<() => void>();

  has(key: keyof T): boolean {
    return this.holders.has(key);
  }

  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };

  constructor(defaults: T) {
    this.defaults = { ...defaults };
    this.members = { ...defaults };
  }

  /** The bound member, or its default. */
  get<K extends keyof T>(key: K): T[K] {
    return this.members[key];
  }

  /**
   * Binds the members `implementation` sets. A member it leaves unset, null
   * or undefined keeps its current binding.
   *
   * @returns The release of this binding. Calling it again does nothing.
   */
  bind(implementation: Partial<T>): () => void {
    const holder = {};
    const bound = (Object.keys(this.defaults) as Array<keyof T>).filter(key =>
      this.take(key, implementation, holder)
    );
    if (bound.length) {
      this.listeners.forEach(notify => notify());
    }
    return () => {
      let changed = false;
      for (const key of bound) {
        if (this.holders.get(key) === holder) {
          this.holders.delete(key);
          this.members[key] = this.defaults[key];
          changed = true;
        }
      }
      if (changed) {
        this.listeners.forEach(notify => notify());
      }
    };
  }

  private take<K extends keyof T>(key: K, implementation: Partial<T>, holder: object): boolean {
    const member = implementation[key];
    if (member === undefined || member === null) {
      return false;
    }
    this.members[key] = member;
    this.holders.set(key, holder);
    return true;
  }
}
