import { agentCallback } from "@/lib/agent-chat/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const POST = agentCallback;
export async function GET() {
  return Response.json(
    { error: "method_not_allowed" },
    { status: 405, headers: { allow: "POST", "cache-control": "no-store" } },
  );
}
