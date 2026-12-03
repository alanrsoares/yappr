import { z } from "zod";

export const VoiceIdSchema = z
  .string()
  .min(1)
  .describe("Voice id the active TTS engine accepts (see GET /voices).");
export type VoiceId = z.infer<typeof VoiceIdSchema>;

export const VoiceReferenceSchema = z.object({
  audio_path: z
    .string()
    .min(1)
    .describe(
      "Absolute path to a reference WAV (5-10s typical) on the daemon's machine.",
    ),
  transcript: z.string().min(1).describe("Exact transcript of the reference."),
});
export type VoiceReference = z.infer<typeof VoiceReferenceSchema>;
export type VoiceReferenceInput = z.input<typeof VoiceReferenceSchema>;

export const SynthesizeRequestSchema = z.object({
  text: z.string().min(1).describe("Plain text to speak."),
  voice: VoiceIdSchema.optional().describe(
    "Omit to use the engine's default voice. Unknown ids fall back to it.",
  ),
  speed: z
    .number()
    .positive()
    .default(1)
    .describe("Speaking-rate multiplier (1.0 = model default)."),
  reference: VoiceReferenceSchema.optional().describe(
    "Optional reference-audio voice clone. Honoured only by engines whose tts_features.cloning is true; others ignore it.",
  ),
});
export type SynthesizeRequest = z.infer<typeof SynthesizeRequestSchema>;
export type SynthesizeRequestInput = z.input<typeof SynthesizeRequestSchema>;

export const VoicesResponseSchema = z.object({
  voices: z.array(VoiceIdSchema),
  default: VoiceIdSchema,
});
export type VoicesResponse = z.infer<typeof VoicesResponseSchema>;

export const TranscribeResponseSchema = z.object({
  text: z.string(),
});
export type TranscribeResponse = z.infer<typeof TranscribeResponseSchema>;

export const McpServerConfigSchema = z.object({
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  url: z.string().optional(),
  name: z.string().optional(),
  /** Per-server tool-call timeout in ms. Falls back to manager default. */
  timeoutMs: z.number().int().positive().optional(),
});
export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

export const McpConfigSchema = z.object({
  mcpServers: z.record(z.string(), McpServerConfigSchema),
});
export type McpConfig = z.infer<typeof McpConfigSchema>;
