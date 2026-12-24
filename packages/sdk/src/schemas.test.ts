import { describe, expect, it } from "bun:test";
import path from "node:path";
import { type ZodType, z } from "zod";

import {
  AddVoiceResponseSchema,
  DeleteVoiceResponseSchema,
  ElevenLabsVoiceSchema,
  ElevenLabsVoicesResponseSchema,
  ForcedAlignmentResponseSchema,
  HealthResponseSchema,
  SynthesizeRequestSchema,
  TranscribeResponseSchema,
  VoicesResponseSchema,
} from "./schemas.js";

interface ObjectSchema {
  properties?: Record<string, unknown>;
  required?: string[];
}

const openapi = (await Bun.file(
  path.join(import.meta.dir, "../../../openapi.json"),
).json()) as { components: { schemas: Record<string, ObjectSchema> } };

const shape = (schema: ZodType, io: "input" | "output") => {
  const json = z.toJSONSchema(schema, { io }) as ObjectSchema;
  return {
    keys: Object.keys(json.properties ?? {}),
    required: json.required ?? [],
  };
};

/**
 * The zod schemas are the client's copy of the server contract
 * (`bun run openapi:export` refreshes openapi.json). Requests: send only
 * fields the server knows, and every field it requires. Responses: read only
 * fields the server sends, and require only fields it always sends.
 */
describe("wire contract vs openapi.json", () => {
  it.each([["SynthesizeRequest", SynthesizeRequestSchema]] as const)(
    "request %s",
    (name, schema) => {
      const server = openapi.components.schemas[name] ?? {};
      const client = shape(schema, "input");
      expect(Object.keys(server.properties ?? {})).toEqual(
        expect.arrayContaining(client.keys),
      );
      expect(client.required).toEqual(
        expect.arrayContaining(server.required ?? []),
      );
    },
  );

  it.each([
    ["VoicesResponse", VoicesResponseSchema],
    ["HealthResponse", HealthResponseSchema],
    ["TranscribeResponse", TranscribeResponseSchema],
    ["ElevenLabsVoice", ElevenLabsVoiceSchema],
    ["ElevenLabsVoicesResponse", ElevenLabsVoicesResponseSchema],
    ["ForcedAlignmentResponse", ForcedAlignmentResponseSchema],
    ["AddVoiceResponse", AddVoiceResponseSchema],
    ["DeleteVoiceResponse", DeleteVoiceResponseSchema],
  ] as const)("response %s", (name, schema) => {
    const server = openapi.components.schemas[name] ?? {};
    const client = shape(schema, "output");
    expect(Object.keys(server.properties ?? {})).toEqual(
      expect.arrayContaining(client.keys),
    );
    expect(server.required ?? []).toEqual(
      expect.arrayContaining(client.required),
    );
  });
});
