/**
 * Typed service registry. A module "provides" a service under a token during
 * init(); other modules "get" it by the same token. Tokens carry the service
 * type, so lookups are type-safe without modules importing each other.
 */
export interface ServiceToken<T> {
  readonly key: symbol;
  readonly name: string;
  /** Phantom field that only exists to carry the type. */
  readonly __type?: T;
}

export function token<T>(name: string): ServiceToken<T> {
  return { key: Symbol(name), name };
}

export class Services {
  private map = new Map<symbol, unknown>();

  provide<T>(t: ServiceToken<T>, value: T): void {
    if (this.map.has(t.key)) throw new Error(`Service "${t.name}" is already provided`);
    this.map.set(t.key, value);
  }

  get<T>(t: ServiceToken<T>): T {
    if (!this.map.has(t.key)) {
      throw new Error(
        `Service "${t.name}" is not available. Is the module that provides it registered before the one asking for it?`,
      );
    }
    return this.map.get(t.key) as T;
  }

  tryGet<T>(t: ServiceToken<T>): T | undefined {
    return this.map.get(t.key) as T | undefined;
  }
}
