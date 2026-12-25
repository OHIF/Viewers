// Compile-time assertions of the SDK consumer type check
// (scripts/verify-sdk-types.mjs). A failed assertion is a compile error.

/** true when T is not any. */
export type IsNotAny<T> = 0 extends 1 & T ? false : true;

/** true when A and B are the same type; any equals only any. */
export type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Compiles only when T is true. */
export type Expect<T extends true> = T;
