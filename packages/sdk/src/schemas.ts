import { z } from "zod";

const VoiceIdSchema = z
  .string()
  .min(1)
  .describe("Voice id the active TTS engine accepts (see GET /voices).");

const VoiceReferenceSchema = z.object({
  audio_path: z
    .string()
    .min(1)
    .describe(
      "Absolute path to a reference WAV (5-10s typical) on the daemon's machine.",
    ),
  transcript: z.string().min(1).describe("Exact transcript of the reference."),
});

export const SynthesizeRequestSchema = z.object({
  text: z.string().min(1).describe("Plain text to speak."),
  voice: VoiceIdSchema.optional().describe(
    "Omit to use the engine's default voice. Unknown ids fall back to it. A saved voice id works on an engine that clones.",
  ),
  speed: z
    .number()
    .positive()
    .default(1)
    .describe("Speaking-rate multiplier (1.0 = model default)."),
  reference: VoiceReferenceSchema.optional().describe(
    "Optional reference-audio voice clone. Honoured only by engines whose tts_features.cloning is true; others ignore it.",
  ),
  design: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe(
      "Natural-language voice description. Honoured only by engines whose tts_features.design is true; a reference wins over it.",
    ),
});
export type SynthesizeRequestInput = z.input<typeof SynthesizeRequestSchema>;

export const VoicesResponseSchema = z.object({
  voices: z.array(VoiceIdSchema),
  default: VoiceIdSchema,
});
export type VoicesResponse = z.infer<typeof VoicesResponseSchema>;

export const HealthResponseSchema = z.object({
  tts: z.string().describe("ready or unavailable"),
  stt: z.string().describe("ready or unavailable"),
  tts_backend: z.string().nullish(),
  stt_backend: z.string().nullish(),
  tts_features: z
    .object({
      cloning: z.boolean(),
      speed: z.boolean().default(false),
      named_voices: z.boolean().default(false),
      design: z.boolean().default(false),
    })
    .nullish(),
  tts_error: z.string().nullish(),
  stt_features: z.object({ diarization: z.boolean() }).nullish(),
  stt_error: z.string().nullish(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

const VoiceprintsSchema = z.array(z.array(z.number()));
/** Opaque speaker state of one recording: send back what the server returned. */
export type Voiceprints = z.infer<typeof VoiceprintsSchema>;

export const TranscribeResponseSchema = z.object({
  text: z.string(),
  segments: z
    .array(
      z.object({
        speaker: z.number().int().positive().describe("Speaker number."),
        start: z.number().describe("Seconds from the start of the upload."),
        text: z.string(),
      }),
    )
    .nullish()
    .describe("The transcript by speaker, when the server labels speakers."),
  speakers: VoiceprintsSchema.nullish(),
});
export type Transcript = z.infer<typeof TranscribeResponseSchema>;

export const ForcedAlignmentResponseSchema = z.object({
  words: z.array(
    z.object({
      text: z.string(),
      start: z.number().describe("Seconds from the start of the audio."),
      end: z.number().describe("Seconds from the start of the audio."),
      loss: z.number().describe("0 is measured, 1 is a guess."),
    }),
  ),
});
export type ForcedAlignment = z.infer<typeof ForcedAlignmentResponseSchema>;

export const ElevenLabsVoiceSchema = z.object({
  voice_id: z.string().min(1),
  name: z.string().min(1),
  source: z.enum(["engine", "cloned"]),
  transcript: z.string().nullish(),
  design: z.string().nullish(),
});
export type ElevenLabsVoice = z.infer<typeof ElevenLabsVoiceSchema>;

export const ElevenLabsVoicesResponseSchema = z.object({
  voices: z.array(ElevenLabsVoiceSchema),
});
export type ElevenLabsVoicesResponse = z.infer<
  typeof ElevenLabsVoicesResponseSchema
>;

export const AddVoiceResponseSchema = z.object({
  voice_id: z.string().min(1),
  requires_verification: z.boolean(),
});
export type AddVoiceResponse = z.infer<typeof AddVoiceResponseSchema>;

export const DeleteVoiceResponseSchema = z.object({
  status: z.string().min(1),
});
export type DeleteVoiceResponse = z.infer<typeof DeleteVoiceResponseSchema>;
