// A wire type is declared once, as a zod schema of `@work-shape/catalyst-api-contract`, and
// core takes its type from there. Where the server holds a wire value more narrowly than a
// client reads it, such as an id as its brand or an `unknown` as the value it writes,
// `Narrowed` names those fields and nothing else: a field the contract adds reaches core too.

import type { agentRuntimeEventSchema } from "@work-shape/catalyst-api-contract";
import type { z } from "zod";

/**
 * `Wire` with the fields of `Narrowing` in their server form. A narrowing that is no subtype
 * of its wire field, or names a field the wire type lacks, does not compile.
 */
export type Narrowed<Wire, Narrowing extends NarrowingOf<Wire, Narrowing>> = Narrow<
  Wire,
  Narrowing
>;

/**
 * A union of wire types told apart by `type`: every member narrowed by `Common`, and each by
 * its entry in `Narrowings`. A member the contract adds reaches core with `Common` alone.
 */
export type NarrowedUnion<
  Wire extends { type: string },
  Common extends NarrowingOf<Wire, Common>,
  Narrowings extends {
    [Type in keyof Narrowings]: Type extends Wire["type"]
      ? NarrowingOf<Extract<Wire, { type: Type }>, Narrowings[Type]>
      : never;
  }
> = Wire extends unknown
  ? Narrow<
      Wire,
      Common & (Wire["type"] extends keyof Narrowings ? Narrowings[Wire["type"]] : unknown)
    >
  : never;

type NarrowingOf<Wire, Narrowing> = {
  [Key in keyof Narrowing]: Key extends keyof Wire ? Wire[Key] : never;
};

type Narrow<Wire, Narrowing> = Simplify<Omit<Wire, keyof Narrowing> & Narrowing>;

type Simplify<T> = { [Key in keyof T]: T[Key] };

type WireRunEvent = z.infer<typeof agentRuntimeEventSchema>;

/** The payload of a run event of the contract, beside the event's type, run, sequence and time. */
export type WireRunEventPayload<Type extends WireRunEvent["type"]> = Omit<
  Extract<WireRunEvent, { type: Type }>,
  "type" | "runId" | "sequence" | "createdAt"
>;
