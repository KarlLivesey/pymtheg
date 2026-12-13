// SPDX-License-Identifier: MIT
import { agentLimits } from "./limits.js";
import type {
  CallToolResult,
  ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { json } from "../shared/identity.js";
export const path = z.string().min(1).max(4096);
export const buffers = z
  .record(path, z.string().max(2 * 1024 * 1024))
  .refine((v) => Object.keys(v).length <= 128, "At most 128 buffers")
  .optional();
export const page = {
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(100).default(20),
};
export const textRange = {
  offset: z.number().int().nonnegative().default(0),
  limit: z
    .number()
    .int()
    .min(1)
    .max(agentLimits.textPageCharacters)
    .default(agentLimits.textPageCharacters),
};

export function guidedEdit<T>(
  schema: z.ZodType<T>,
  value: unknown,
  label: string,
  readAction: string,
): T {
  const checked = schema.safeParse(value);
  if (checked.success) return checked.data;
  const field = checked.error.issues[0]?.path.map(String).join(".") || "kind";
  throw Error(
    `Invalid ${label} edit at ${field}. Use design_interface with action ${readAction} to get an editable template, then fill its required fields.`,
  );
}
function responseText(value: Record<string, unknown>) {
  return json({ viewSchema: "pymtheg.agent/v1", ...value });
}

export function responseBytes(value: Record<string, unknown>) {
  return Buffer.byteLength(responseText(value));
}

type OverflowHandler = (text: string) => CallToolResult;

export function output(
  value: Record<string, unknown>,
  failed = false,
  overflow:
    | string
    | OverflowHandler = "request a smaller page or a specific property.",
): CallToolResult {
  const text = responseText(value);
  if (Buffer.byteLength(text) > agentLimits.responseBytes) {
    if (typeof overflow === "function") return overflow(text);
    throw Error(`Response exceeds 256 KiB; ${overflow}`);
  }
  return {
    ...(failed ? { isError: true } : {}),
    content: [{ type: "text", text }],
    structuredContent: JSON.parse(text) as Record<string, unknown>,
  };
}
export const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
};
export function progress(ctx: ServerContext) {
  let count = 0;
  return (phase: string) => {
    const token = ctx.mcpReq._meta?.progressToken;
    if (token !== undefined)
      void ctx.mcpReq
        .notify({
          method: "notifications/progress",
          params: { progressToken: token, progress: ++count, message: phase },
        })
        .catch(() => {});
  };
}
