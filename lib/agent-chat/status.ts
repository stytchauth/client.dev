import type { ChatResult } from "./gateway.ts";

export function statusJson(result: ChatResult): string {
  return JSON.stringify({
    ok: true,
    status: 200,
    connection: result.connection,
    message: result.message,
    simulated: false as const,
  });
}
