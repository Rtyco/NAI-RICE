import { z } from 'zod';
import { exportQualitySchema, exportRequestSchema } from '../validation/schemas';

export const risuFieldsSchema = z.object({
  name: z.string(),
  nickname: z.string().default(''),
  creator: z.string(),
  characterVersion: z.string(),
  tags: z.array(z.string()),
  description: z.string(),
  personality: z.string(),
  scenario: z.string(),
  firstMessage: z.string(),
  alternateGreetings: z.array(z.string()),
  exampleMessage: z.string().default(''),
  systemPrompt: z.string(),
  postHistoryInstructions: z.string(),
  creatorNotes: z.string(),
  additionalText: z.string().default(''),
  depthPromptDepth: z.number().int().min(0).max(1000).default(0),
  depthPromptText: z.string().default(''),
  backgroundHTML: z.string().default(''),
  defaultVariables: z.string().default(''),
  customModuleToggle: z.string().default(''),
});

export const risuLoreEntrySchema = z.object({
  uid: z.string().min(1),
  name: z.string(),
  keys: z.array(z.string()),
  secondaryKeys: z.array(z.string()).default([]),
  content: z.string(),
  enabled: z.boolean(),
  constant: z.boolean(),
  selective: z.boolean().default(false),
  useRegex: z.boolean().default(false),
  insertionOrder: z.number(),
  activationPercent: z.number().min(0).max(100).optional(),
});

export const risuPackScenesSchema = z.object({
  projectId: z.string().min(1),
  items: z
    .array(
      z.object({
        generationId: z.string().min(1),
        assetName: z.string().min(1),
      }),
    )
    .min(1),
  format: z.enum(['png', 'webp', 'avif']),
  quality: exportQualitySchema,
  processing: exportRequestSchema.shape.processing,
  conflictMode: z.enum(['replace', 'rename']),
  setFirstAsPortrait: z.boolean().optional(),
});

export const risuCardDraftSchema = z.object({
  name: z.string(),
  fields: risuFieldsSchema.partial().optional(),
  lorebookName: z.string().optional(),
  loreEntries: z
    .array(
      z.object({
        name: z.string(),
        keys: z.array(z.string()).optional(),
        content: z.string(),
        enabled: z.boolean().optional(),
        constant: z.boolean().optional(),
      }),
    )
    .optional(),
  source: z
    .object({
      characterId: z.string().min(1).optional(),
      folder: z.string().min(1).optional(),
      projectId: z.string().min(1).optional(),
    })
    .optional(),
});
